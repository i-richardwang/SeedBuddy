import { describe, expect, test } from "bun:test";

import { agentOperations } from "../../agent/operations";
import { issueApiKey } from "../../auth/api-keys";
import { agentHeaders, apiKeyHeaders, signInAs } from "../../testing/auth";
import { serveAgentInterface, serveAgentOperationCall } from "./agent";

async function post(body?: string): Promise<Request> {
  return new Request("http://workbench/api/agent/op", {
    headers: await agentHeaders(),
    method: "POST",
    ...(body === undefined ? {} : { body }),
  });
}

describe("agent HTTP surface", () => {
  test("describes the interface with every operation", async () => {
    const described = (await (
      await serveAgentInterface(
        new Request("http://workbench/api/agent/operations", {
          headers: await agentHeaders(),
        }),
      )
    ).json()) as {
      call: string;
      upload: string;
      operations: { name: string }[];
    };
    expect(described.call).toContain("/api/agent/");
    expect(described.upload).toContain("/api/images");
    expect(described.operations.map(({ name }) => name)).toEqual([
      ...agentOperations.keys(),
    ]);
  });

  test("the public routes require a live experiments-scoped key", async () => {
    const denied = await serveAgentInterface(
      new Request("http://workbench/api/agent/operations"),
    );
    expect(denied.status).toBe(401);
    const { error } = (await denied.json()) as { error: { code: string } };
    expect(error.code).toBe("unauthorized");

    const { user } = await signInAs("member");
    const issued = await issueApiKey(user.id, {
      name: "Agent HTTP",
      scopes: ["experiments"],
      expiresInDays: null,
    });
    const headers = apiKeyHeaders(issued.secret);
    const described = await serveAgentInterface(
      new Request("http://workbench/api/agent/operations", { headers }),
    );
    expect(described.status).toBe(200);
    const catalog = await described.json();
    expect(
      catalog.operations.every((op: { scopes: string[] }) =>
        op.scopes.includes("experiments"),
      ),
    ).toBe(true);
    expect(
      (
        await serveAgentOperationCall(
          "list-models",
          new Request("http://workbench/api/agent/list-models", {
            method: "POST",
            headers,
          }),
        )
      ).status,
    ).toBe(401);

    const called = await serveAgentOperationCall(
      "list-experiments",
      new Request("http://workbench/api/agent/list-experiments", {
        method: "POST",
        headers,
        body: "{}",
      }),
    );
    expect(called.status).toBe(200);
  });

  test("an empty body calls the operation with no input", async () => {
    const response = await serveAgentOperationCall(
      "list-experiments",
      await post(),
    );
    expect(response.status).toBe(200);
    const { result } = (await response.json()) as { result: unknown };
    expect(Array.isArray(result)).toBe(true);
  });

  test("a body that is not JSON answers 400", async () => {
    const response = await serveAgentOperationCall(
      "list-experiments",
      await post("not json"),
    );
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(error).toEqual({
      code: "invalid_request",
      message: "Request body must be JSON",
    });
  });

  test("an unknown operation answers 404", async () => {
    const response = await serveAgentOperationCall(
      "open-portal",
      await post("{}"),
    );
    expect(response.status).toBe(404);
    const { error } = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(error.code).toBe("not_found");
    expect(error.message).toBe("Unknown operation");
  });

  test("invalid input answers 400 naming the offending field", async () => {
    const response = await serveAgentOperationCall(
      "create-experiment",
      await post(JSON.stringify({ name: "" })),
    );
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as {
      error: { code: string; message: string };
    };
    expect(error.code).toBe("invalid_request");
    expect(error.message).toContain("Experiment name is required");
  });
});
