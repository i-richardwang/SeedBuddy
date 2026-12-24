import { beforeAll, describe, expect, test } from "bun:test";

import type { ApiScope } from "../src/domain/auth/integrations";
import { storeAnnotation } from "../src/server/annotations/public";
import { issueApiKey } from "../src/server/auth/public";
import { createObservation } from "../src/server/experiments/observations";
import { database } from "../src/server/infra/db/client";
import {
  modelSampleRemovals,
  modelSampleSources,
  modelSamples,
} from "../src/server/infra/db/schema";
import { createModel } from "../src/server/models/public";
import { apiKeyHeaders, signInAs } from "../src/server/testing/auth";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitsOf,
} from "../src/server/testing/experiments";
import { storeTexts } from "../src/server/testing/images";
import { modernRequest, rpcMessage } from "../src/server/testing/mcp";
import { serveAgentOperationCall } from "../src/server/transport/http/agent";
import { serveMcp } from "../src/server/transport/mcp/server";

type Input = Record<string, unknown>;
/** What an entry answered: the operation's result, or why it was refused and with which code. */
type Answer = { result: unknown } | { refused: string; code: string };
type Call = (secret: string, name: string, input: Input) => Promise<Answer>;

const http: Call = async (secret, name, input) => {
  const response = await serveAgentOperationCall(
    name,
    new Request(`http://workbench/api/agent/${name}`, {
      method: "POST",
      headers: apiKeyHeaders(secret),
      body: JSON.stringify(input),
    }),
  );
  const body = await response.json();
  if (response.ok) return body;
  const { code, message } = body.error;
  // Over HTTP a conflict is a status too.
  expect(response.status === 409).toBe(code === "conflict");
  return { refused: message, code };
};

const mcp: Call = async (secret, name, input) => {
  const response = await serveMcp(
    modernRequest(
      `${process.env.BETTER_AUTH_URL}/api/mcp`,
      "tools/call",
      { name, arguments: input },
      secret,
    ),
  );
  const { result, error } = await rpcMessage(response);
  if (error) return { refused: error.message, code: String(error.code) };
  if (!result.isError) return { result: result.structuredContent };
  const { text } = result.content[0];
  // Input that does not fit the schema is refused before the operation, in words alone.
  if (!text.startsWith("{")) return { refused: text, code: "invalid_request" };
  const { code, message } = JSON.parse(text);
  return { refused: message, code };
};

const secrets = {} as Record<"experiments" | "models" | "both", string>;

beforeAll(async () => {
  const { user } = await signInAs("member");
  const issue = async (scopes: ApiScope[]) =>
    (
      await issueApiKey(user.id, {
        name: scopes.join(" and "),
        scopes,
        expiresInDays: null,
      })
    ).secret;
  secrets.experiments = await issue(["experiments"]);
  secrets.models = await issue(["models"]);
  secrets.both = await issue(["experiments", "models"]);
});

/** Everything that says what is among any model's samples, or will be. */
async function corpora() {
  const db = await database();
  return {
    sources: await db.select().from(modelSampleSources),
    samples: await db.select().from(modelSamples),
    removals: await db.select().from(modelSampleRemovals),
  };
}

/** An experiment with one photograph that would join its model's samples, were it a source. */
async function ready(name: string) {
  const { id: model } = await createModel({
    id: name,
    name,
    classes: ["seed"],
  });
  const experiment = await createExperiment({
    model,
    name,
    inoculatedOn: INOCULATED,
  });
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(
    experiment.id,
    observation.id,
    await unitsOf(experiment.id),
    { "A-1": name },
  );
  const [digest] = await storeTexts([name]);
  await storeAnnotation(
    { modelId: model, digest: digest! },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  return { model, experiment: experiment.id, digest: digest! };
}

// HTTP refuses the call; over MCP the tool does not exist for that key.
describe.each([
  ["HTTP", http, "authorized scope is required"],
  ["MCP", mcp, "not found"],
] as const)("a key over %s", (entry, call, unavailable) => {
  const denied = {
    refused: expect.stringContaining(unavailable),
    code: expect.any(String),
  };
  const id = (name: string) => `${entry.toLowerCase()}-${name}`;

  test("for experiments alone says nothing about a model's samples", async () => {
    const { model, experiment, digest } = await ready(id("outsider"));
    const refusals = async () => {
      const before = await corpora();
      for (const [name, input] of [
        ["set-model-sample-source", { model, experiment, enabled: true }],
        ["set-model-sample-source", { model, experiment, enabled: false }],
        ["list-model-sample-sources", { model }],
        ["add-model-samples", { model, images: { experiment } }],
        ["set-sample-split", { model, digest, split: "val" }],
        ["remove-model-samples", { model, digests: [digest] }],
      ] as const)
        expect(await call(secrets.experiments, name, input)).toEqual(denied);
      expect(await corpora()).toEqual(before);
    };
    await refusals();
    // Nor does it end what somebody with a say over the model began.
    expect(
      await call(secrets.models, "set-model-sample-source", {
        model,
        experiment,
        enabled: true,
      }),
    ).toEqual({ result: { added: 1 } });
    await refusals();
  });

  test("for experiments creates and edits them without touching any samples", async () => {
    const { model, experiment } = await ready(id("editor"));
    const { id: other } = await createModel({
      id: id("editor-other"),
      name: id("editor other"),
      classes: ["seed"],
    });
    const before = await corpora();
    const created = {
      model,
      name: id("created"),
      inoculatedOn: INOCULATED,
      treatments: [{ name: "A", replicates: 1 }],
    };
    const answer = await call(
      secrets.experiments,
      "create-experiment",
      created,
    );
    if ("refused" in answer) throw new Error(answer.refused);
    const { id: draft } = answer.result as { id: string };
    const edited = (target: string, name: string) => ({
      experiment: target,
      name,
      plantMaterial: "",
      explantType: "",
      baseMedium: "",
      notes: "Edited",
      inoculatedOn: INOCULATED,
      countsUnclear: true,
      measurement: {
        baselineMode: "measured_day",
        numeratorClasses: ["seed"],
        denominatorClasses: ["seed"],
      },
    });
    for (const input of [
      edited(experiment, id("edited")),
      { ...edited(draft, id("moved")), model: other },
    ])
      expect(
        await call(secrets.experiments, "update-experiment", input),
      ).toHaveProperty("result");
    expect(await corpora()).toEqual(before);

    // The setting is gone from both, so even a key for models cannot reach samples this way.
    const unknown = {
      refused: expect.stringContaining("syncSamples"),
      code: "invalid_request",
    };
    for (const secret of [secrets.experiments, secrets.both]) {
      expect(
        await call(secret, "create-experiment", {
          ...created,
          name: id("again"),
          syncSamples: true,
        }),
      ).toEqual(unknown);
      expect(
        await call(secret, "update-experiment", {
          ...edited(experiment, id("edited")),
          syncSamples: true,
        }),
      ).toEqual(unknown);
    }
    expect(await corpora()).toEqual(before);
  });

  test("for experiments cannot take one out of its model's sources by changing its model", async () => {
    const { id: model } = await createModel({
      id: id("source"),
      name: id("source"),
      classes: ["seed"],
    });
    const { id: other } = await createModel({
      id: id("source-other"),
      name: id("source other"),
      classes: ["seed"],
    });
    // Nothing is recorded yet, so nothing but the source holds the experiment to its model.
    const { id: experiment, measurement } = await createExperiment({
      model,
      name: id("source"),
      inoculatedOn: INOCULATED,
    });
    const turn = (enabled: boolean) =>
      call(secrets.models, "set-model-sample-source", {
        model,
        experiment,
        enabled,
      });
    expect(await turn(true)).toHaveProperty("result");
    const before = await corpora();
    const change = (secret: string) =>
      call(secret, "update-experiment", {
        experiment,
        name: id("source"),
        plantMaterial: "",
        explantType: "",
        baseMedium: "",
        notes: "",
        inoculatedOn: INOCULATED,
        countsUnclear: false,
        measurement,
        model: other,
      });
    // A key for both ends it in the open, as a decision about the model.
    for (const secret of [secrets.experiments, secrets.both])
      expect(await change(secret)).toEqual({
        refused: expect.stringContaining("before changing its model"),
        code: "conflict",
      });
    expect(await corpora()).toEqual(before);
    expect(await turn(false)).toHaveProperty("result");
    expect(await change(secrets.experiments)).toMatchObject({
      result: { modelId: other },
    });
  });

  test("for experiments cannot take one out of its model's sources by deleting it", async () => {
    const { id: model } = await createModel({
      id: id("deleted"),
      name: id("deleted"),
      classes: ["seed"],
    });
    const { id: experiment } = await createExperiment({
      model,
      name: id("deleted"),
      inoculatedOn: INOCULATED,
    });
    const turn = (enabled: boolean) =>
      call(secrets.models, "set-model-sample-source", {
        model,
        experiment,
        enabled,
      });
    const remove = (secret: string) =>
      call(secret, "delete-experiment", { experiment });
    const sources = async () =>
      (await corpora()).sources.filter((row) => row.modelId === model);
    expect(await turn(true)).toHaveProperty("result");
    for (const secret of [secrets.experiments, secrets.both])
      expect(await remove(secret)).toEqual({
        refused: expect.stringContaining("before deleting it"),
        code: "conflict",
      });
    expect(await sources()).toEqual([
      { modelId: model, experimentId: experiment },
    ]);
    expect(await turn(false)).toHaveProperty("result");
    expect(await remove(secrets.experiments)).toHaveProperty("result");
    expect(await sources()).toEqual([]);
  });

  test("for models decides which experiments its samples come from, and edits none", async () => {
    const { model, experiment, digest } = await ready(id("curator"));
    const turn = (enabled: boolean) =>
      call(secrets.models, "set-model-sample-source", {
        model,
        experiment,
        enabled,
      });
    const states = async () => {
      const answer = await call(secrets.models, "list-model-sample-sources", {
        model,
      });
      if ("refused" in answer) throw new Error(answer.refused);
      return (answer.result as { experiment: string; enabled: boolean }[]).map(
        ({ experiment, enabled }) => [experiment, enabled],
      );
    };
    expect(await states()).toEqual([[experiment, false]]);
    expect(await turn(true)).toEqual({ result: { added: 1 } });
    expect(await states()).toEqual([[experiment, true]]);
    expect(await turn(false)).toEqual({ result: { added: 0 } });
    expect(await states()).toEqual([[experiment, false]]);
    expect(
      (await corpora()).samples.filter((row) => row.modelId === model),
    ).toMatchObject([{ imageId: digest }]);
    expect(
      await call(secrets.models, "delete-experiment", { experiment }),
    ).toEqual(denied);
  });
});
