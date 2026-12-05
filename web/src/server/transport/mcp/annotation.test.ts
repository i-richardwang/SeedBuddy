import { describe, expect, test } from "bun:test";

import { disconnectMcpClient, listMcpClients } from "../../auth/mcp-clients";
import { createModel } from "../../models/public";
import { authorizeMcpClient, signInAs } from "../../testing/auth";
import { observeImagesForModel } from "../../testing/experiments";
import { legacyRequest, modernRequest, rpcMessage } from "../../testing/mcp";
import { serveMcp } from "./server";

const annotationEndpoint = () => `${process.env.BETTER_AUTH_URL}/api/mcp`;
const experimentsEndpoint = () => `${process.env.BETTER_AUTH_URL}/api/mcp`;

async function toolNames(response: Response): Promise<string[]> {
  expect(response.status).toBe(200);
  return (await rpcMessage(response)).result.tools
    .map((tool: { name: string }) => tool.name)
    .sort();
}

const ANNOTATION_TOOLS = [
  "annotation-cancel",
  "annotation-context",
  "find-images",
  "annotation-inspect",
  "annotation-next",
  "annotation-pending",
  "annotation-preview",
  "annotation-read",
  "annotation-start",
  "annotation-submit",
  "annotation-view",
  "changeset-append",
  "changeset-create",
  "changeset-cancel",
  "list-models",
  "list-model-samples",
  "list-model-tags",
  "changeset-list",
  "changeset-read",
  "changeset-submit",
];

describe("annotation MCP authorization", () => {
  const annotation = (
    token: string,
    method: string,
    params?: Record<string, unknown>,
  ) => serveMcp(modernRequest(annotationEndpoint(), method, params, token));
  const experiments = (token: string) =>
    serveMcp(
      modernRequest(experimentsEndpoint(), "tools/list", undefined, token),
    );
  test("tool hints warn that cancellation discards progress, submission is idempotent and reads change nothing", async () => {
    const { headers } = await signInAs("member");
    const { accessToken } = await authorizeMcpClient(headers, {
      scope: "annotation",
    });
    const response = await annotation(accessToken, "tools/list");
    expect(response.status).toBe(200);
    const { tools } = (await rpcMessage(response)).result;
    const tool = (name: string) =>
      tools.find((item: { name: string }) => item.name === name);
    expect(tool("annotation-cancel").annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
    });
    expect(tool("annotation-submit").annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(tool("annotation-pending").annotations.readOnlyHint).toBe(true);
    expect(tool("annotation-read").annotations.readOnlyHint).toBe(true);
    expect(tool("annotation-next").annotations.readOnlyHint).toBe(false);
    for (const name of ANNOTATION_TOOLS)
      expect(tool(name).outputSchema).toBeDefined();
    expect(tool("annotation-context").annotations.readOnlyHint).toBe(true);
    expect(tool("annotation-view").annotations.readOnlyHint).toBe(true);
    const invalid = await annotation(accessToken, "tools/call", {
      name: "annotation-submit",
      arguments: {},
    });
    const invalidResult = (await rpcMessage(invalid)).result;
    expect(invalidResult.isError).toBe(true);
    expect(invalidResult.content[0].text).toContain("Input validation error");
    const missing = await annotation(accessToken, "tools/call", {
      name: "annotation-view",
      arguments: { taskId: "missing-task" },
    });
    const missingResult = (await rpcMessage(missing)).result;
    expect(missingResult.isError).toBe(true);
    expect(JSON.parse(missingResult.content[0].text)).toMatchObject({
      code: "not_found",
      message: expect.any(String),
    });
  });

  test("a request without a token is challenged toward the annotation resource metadata", async () => {
    const response = await serveMcp(
      modernRequest(annotationEndpoint(), "tools/list"),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `${process.env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/api/mcp`,
    );
  });

  test("each server opens only to grants for it, and one client can hold both", async () => {
    const { user, headers } = await signInAs("member");
    const forExperiments = await authorizeMcpClient(headers);
    expect(
      await toolNames(
        await annotation(forExperiments.accessToken, "tools/list"),
      ),
    ).not.toContain("annotation-read");

    const forAnnotation = await authorizeMcpClient(headers, {
      scope: "annotation",
    });
    expect(
      await toolNames(
        await annotation(forAnnotation.accessToken, "tools/list"),
      ),
    ).toEqual([...ANNOTATION_TOOLS].sort());
    expect(
      await toolNames(await experiments(forAnnotation.accessToken)),
    ).not.toContain("list-experiments");
    const experimentTools = await toolNames(
      await experiments(forExperiments.accessToken),
    );
    expect(experimentTools).toContain("list-experiments");
    expect(experimentTools.some((name) => name.startsWith("annotation_"))).toBe(
      false,
    );

    const both = await authorizeMcpClient(headers, {
      scope: "annotation",
      clientId: forExperiments.clientId,
    });
    expect((await annotation(both.accessToken, "tools/list")).status).toBe(200);
    expect((await experiments(forExperiments.accessToken)).status).toBe(200);
    const clients = await listMcpClients(user.id);
    expect(
      clients.find((client) => client.clientId === forExperiments.clientId)
        ?.scopes,
    ).toEqual(["experiments", "annotation"]);

    for (const client of clients) await disconnectMcpClient(user.id, client.id);
    expect((await annotation(both.accessToken, "tools/list")).status).toBe(401);
    expect((await experiments(forExperiments.accessToken)).status).toBe(401);
  });

  test("a grant for one server cannot be refreshed into a token for the other", async () => {
    const { headers } = await signInAs("member");
    const { clientId, refreshToken } = await authorizeMcpClient(headers);
    expect(refreshToken).toBeDefined();
    const refreshed = await fetch(
      `${process.env.BETTER_AUTH_URL}/api/auth/oauth2/token`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken!,
          client_id: clientId,
          resource: annotationEndpoint(),
          scope: "annotation",
        }),
      },
    );
    expect(refreshed.ok).toBe(false);
    expect(((await refreshed.json()) as { error: string }).error).toBe(
      "invalid_scope",
    );
  });

  test("an agent finds the images waiting for it and annotates them region by region", async () => {
    const { headers } = await signInAs("member");
    const { accessToken } = await authorizeMcpClient(headers, {
      scope: "annotation",
    });
    const model = await createModel({
      id: "mcp-annotation",
      name: "Annotation over MCP",
      classes: ["ungerminated", "germinated"],
      annotation: {
        instructions: "Box every seed.",
        coreSize: 512,
        halo: 32,
        displayScale: 1,
      },
    });
    const observed = await observeImagesForModel(
      "mcp-annotation",
      ["mcp-annotation"],
      model.id,
    );
    const ref = { digest: observed.digests[0]!, model: model.id };
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await annotation(accessToken, "tools/call", {
        name,
        arguments: args,
      });
      expect(response.status).toBe(200);
      const result = (await rpcMessage(response)).result;
      if (!result.isError)
        expect(result.structuredContent).toEqual(
          JSON.parse(result.content[0].text),
        );
      return result;
    };
    const pending = async () =>
      JSON.parse(
        (await call("annotation-pending", { model: model.id })).content[0].text,
      );
    expect(await pending()).toMatchObject({
      total: 1,
      images: [{ ref, progress: null }],
    });
    const inspect = await call("annotation-inspect", {
      ref,
      points: [{ x: 1, y: 2 }],
    });
    expect(
      inspect.content.filter((p: { type: string }) => p.type === "image"),
    ).toHaveLength(2);
    expect(JSON.parse(inspect.content[0].text)).toMatchObject({
      revisionId: null,
      crop: { x: 0, y: 0 },
      coordinateSpace: expect.stringContaining("original image pixels"),
    });
    expect(
      inspect.content
        .filter((p: { type: string }) => p.type === "text")
        .map((p: { text: string }) => p.text),
    ).toEqual([
      expect.any(String),
      expect.stringContaining("CLEAN"),
      expect.stringContaining("CANONICAL"),
    ]);
    const created = await call("changeset-create", {
      model: model.id,
      title: "Local doubt",
    });
    const { changesetId } = created.structuredContent;
    expect((await call("changeset-submit", { changesetId })).isError).toBe(
      true,
    );
    const discarded = (
      await call("changeset-create", { model: model.id, title: "Discard" })
    ).structuredContent;
    expect(
      (await call("changeset-cancel", { changesetId: discarded.changesetId }))
        .structuredContent.cancelled,
    ).toBe(true);
    expect(
      (await call("changeset-read", { changesetId: discarded.changesetId }))
        .isError,
    ).toBe(true);
    const append = {
      changesetId,
      digest: ref.digest,
      baseRevisionId: null,
      ops: [
        { type: "flag", point: { x: 1, y: 2 }, reason: "Possible omission" },
      ],
    };
    const first = await call("changeset-append", append);
    expect((await call("changeset-append", append)).content).toEqual(
      first.content,
    );
    const submitted = await call("changeset-submit", { changesetId });
    expect((await call("changeset-cancel", { changesetId })).isError).toBe(
      true,
    );
    expect(JSON.parse(submitted.content[0].text)).toMatchObject({
      batch: { frozen: true },
      ops: [{ status: "pending" }],
    });
    expect((await call("changeset-append", append)).isError).toBe(true);
    const refused = await call("annotation-start", {
      ref,
      input: [
        {
          id: "weed",
          class: "weed",
          bbox: { x: 0, y: 0, width: 1, height: 1 },
        },
      ],
    });
    expect(refused).toMatchObject({
      isError: true,
      content: [
        {
          text: JSON.stringify({
            code: "invalid_request",
            message: "AI annotation input uses unknown class: weed",
          }),
        },
      ],
    });
    const started = await call("annotation-start", { ref });
    expect(started.isError).toBeUndefined();
    expect((await pending()).images[0].progress).toEqual({
      completed: 0,
      total: 1,
    });
    const next = await call("annotation-next", { ref });
    const { taskId } = JSON.parse(next.content[0].text);
    const context = await call("annotation-context", { taskId });
    expect(
      context.content.filter((item: { type: string }) => item.type === "image"),
    ).toHaveLength(1);
    const viewed = await call("annotation-view", { taskId });
    expect(JSON.parse(viewed.content[0].text).contextId).toBe(
      JSON.parse(context.content[0].text).contextId,
    );
    expect(
      viewed.content.filter((item: { type: string }) => item.type === "image"),
    ).toHaveLength(1);
    const preview = await call("annotation-preview", {
      taskId,
      instances: [],
    });
    expect(preview.isError).toBeUndefined();
    const { proposalId } = JSON.parse(preview.content[0].text);
    const submit = await call("annotation-submit", { taskId, proposalId });
    expect(JSON.parse(submit.content[0].text).status).toBe("succeeded");
    expect(await pending()).toEqual({ total: 0, images: [] });
    const read = JSON.parse(
      (await call("annotation-read", { ref })).content[0].text,
    );
    expect(read.ref).toEqual(ref);
    expect(read.reading).toBeNull();
    expect(read.pendingScan).toMatchObject({ initial: true });
    expect(read.pendingAi).toHaveLength(1);
    expect(read.pendingAi).toMatchObject([
      { changesetId, op: { type: "flag" } },
    ]);
    expect(read.review).toBeNull();
    const partial = {
      ref,
      input: "pending",
      scope: [{ x: 0, y: 0, width: 8, height: 8 }],
    };
    const redraw = await call("annotation-start", partial);
    expect(redraw.isError).toBeUndefined();
    expect(JSON.parse(redraw.content[0].text).progress.total).toBe(1);
    expect((await call("annotation-start", partial)).isError).toBe(true);
    expect((await call("annotation-cancel", { ref })).isError).toBeUndefined();
    expect((await call("annotation-next", { ref })).isError).toBe(true);

    for (const method of ["GET", "DELETE"]) {
      const response = await serveMcp(
        new Request(annotationEndpoint(), {
          method,
          headers: {
            host: new URL(annotationEndpoint()).host,
            authorization: `Bearer ${accessToken}`,
          },
        }),
      );
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  test("advertises built-in annotation workflow prompts over MCP", async () => {
    const { headers } = await signInAs("member");
    const { accessToken } = await authorizeMcpClient(headers, {
      scope: "annotation",
    });
    const listResponse = await annotation(accessToken, "prompts/list");
    expect(listResponse.status).toBe(200);
    const listed = (await rpcMessage(listResponse)).result.prompts
      .map((prompt: { name: string }) => prompt.name)
      .sort();
    expect(listed).toEqual(["annotate-initial", "calibrate-annotations"]);

    const initialResponse = await annotation(accessToken, "prompts/get", {
      name: "annotate-initial",
      arguments: { model: "seed-detector", image: "dish-01.jpg" },
    });
    expect(initialResponse.status).toBe(200);
    const initialText: string = (await rpcMessage(initialResponse)).result
      .messages[0].content.text;
    expect(initialText).toContain("Target model: seed-detector.");
    expect(initialText).toContain("Target image: dish-01.jpg.");
    expect(initialText).toContain("\n\n1. Discover and inspect the target:");
    expect(initialText).toContain("annotation-context");
    expect(initialText).toContain("0-1000");

    const calibrateResponse = await annotation(accessToken, "prompts/get", {
      name: "calibrate-annotations",
      arguments: {
        model: "seed-detector",
        goal: "Fix duplicate detections",
        changesetId: "11111111-1111-4111-8111-111111111111",
      },
    });
    expect(calibrateResponse.status).toBe(200);
    const calibrateText: string = (await rpcMessage(calibrateResponse)).result
      .messages[0].content.text;
    expect(calibrateText).toContain(
      "Shared changeset ID: 11111111-1111-4111-8111-111111111111",
    );
    expect(calibrateText).toContain("\n\n1. Route rule:");
    expect(calibrateText).toContain("original image pixel coordinates");
    expect(calibrateText).toContain(
      "do not call changeset-create or changeset-submit",
    );

    const invalidChangesetId = await annotation(accessToken, "prompts/get", {
      name: "calibrate-annotations",
      arguments: { changesetId: "not-a-uuid" },
    });
    expect(invalidChangesetId.status).toBe(200);
    expect((await rpcMessage(invalidChangesetId)).error).toBeDefined();
  });
});

test("legacy annotation initialization negotiates tools without creating a session", async () => {
  const { headers } = await signInAs("member");
  const { accessToken } = await authorizeMcpClient(headers, {
    scope: "annotation",
  });
  const response = await serveMcp(
    legacyRequest(
      annotationEndpoint(),
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "annotation-compatibility-test", version: "1" },
      },
      accessToken,
    ),
  );
  expect(response.status).toBe(200);
  expect(response.headers.has("mcp-session-id")).toBe(false);
  expect((await rpcMessage(response)).result).toMatchObject({
    protocolVersion: "2025-06-18",
    capabilities: { tools: {}, prompts: {} },
  });
  const notified = await serveMcp(
    legacyRequest(
      annotationEndpoint(),
      "notifications/initialized",
      undefined,
      accessToken,
    ),
  );
  expect(notified.status).toBe(202);
  expect(
    await toolNames(
      await serveMcp(
        legacyRequest(
          annotationEndpoint(),
          "tools/list",
          undefined,
          accessToken,
        ),
      ),
    ),
  ).toEqual([...ANNOTATION_TOOLS].sort());
});
