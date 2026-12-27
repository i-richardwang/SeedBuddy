import { describe, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { ExperimentNotFoundError } from "../../domain/experiments/errors";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import { database } from "../infra/db/client";
import { models } from "../infra/db/schema";
import { createModel } from "../models/public";
import { readModel } from "../models/registry";
import { signInAs } from "../testing/auth";
import { observeImages } from "../testing/experiments";
import { type AgentOperation, command, query } from "./definition";
import { executeAgentOperation, executeAgentTool } from "./execution";
import { agentOperations } from "./operations";
import { failure } from "./testing";

const account = (await signInAs("member")).user.id;

async function executeWithRegistry(
  name: string,
  input: unknown,
  registry: ReadonlyMap<string, AgentOperation>,
) {
  const get = spyOn(agentOperations, "get").mockImplementation((key) =>
    registry.get(key),
  );
  try {
    return await executeAgentOperation(name, input, account);
  } finally {
    get.mockRestore();
  }
}

function registryOf(
  ...operations: AgentOperation[]
): Map<string, AgentOperation> {
  return new Map(operations.map((operation) => [operation.name, operation]));
}

describe("agent execution", () => {
  test("an unknown operation reports a concise error", async () => {
    const result = await executeAgentOperation("open-portal", {}, account);
    expect(failure(result).code).toBe("not_found");
    expect(failure(result).message).toBe("Unknown operation");
  });

  test("prototype members are not operations", async () => {
    for (const name of ["toString", "constructor", "__proto__"]) {
      expect(failure(await executeAgentOperation(name, {}, account)).code).toBe(
        "not_found",
      );
    }
  });

  test("invalid input reports validation, not a defect", async () => {
    const result = await executeAgentOperation(
      "create-experiment",
      {
        model: "seed-detector",
        name: "",
      },
      account,
    );
    expect(failure(result).code).toBe("invalid_request");
    expect(failure(result).message).toContain("Experiment name is required");
  });

  test("a missing record answers not found, not an empty success", async () => {
    const absent = crypto.randomUUID();
    const read = await executeAgentOperation(
      "get-experiment",
      {
        experiment: absent,
      },
      account,
    );
    expect(failure(read)).toEqual({
      code: "not_found",
      message: `Unknown experiment: ${absent}`,
    });

    const created = await executeAgentOperation(
      "create-experiment",
      {
        name: "Unknown binding",
        model: "nobody",
        inoculatedOn: "2026-08-01",
        treatments: [{ name: "A", replicates: 1 }],
      },
      account,
    );
    expect(failure(created).code).toBe("not_found");
    expect(failure(created).message).toContain("Unknown model");
  });

  test("defects are logged and sanitized, wherever they arose", async () => {
    const registry = registryOf(
      command({
        scopes: ["models"],
        transaction: "operation",
        name: "breaks",
        description: "Throws a non-domain error",
        destructive: false,
        input: z.strictObject({}),
        output: z.null(),
        handler: () => Promise.reject(new TypeError("internal detail")),
      }),
      command({
        scopes: ["models"],
        transaction: "operation",
        name: "lies",
        description: "Returns a value its output contract forbids",
        destructive: false,
        input: z.strictObject({}),
        output: z.null(),
        handler: async () => "wrong" as unknown as null,
      }),
    );

    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      const defect = await executeWithRegistry("breaks", {}, registry);
      expect(failure(defect)).toEqual({
        code: "internal_error",
        message: "Internal error",
      });
      const contract = await executeWithRegistry("lies", {}, registry);
      expect(failure(contract)).toEqual({
        code: "internal_error",
        message: "Internal error",
      });
      expect(log).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });

  test("a command that fails leaves nothing behind", async () => {
    const id = `rolled-back-${crypto.randomUUID()}`;
    const registry = registryOf(
      command({
        scopes: ["models"],
        transaction: "operation",
        name: "writes-then-fails",
        description: "Writes a row and then rejects the request",
        destructive: false,
        input: z.strictObject({}),
        output: z.null(),
        handler: async (_input, db) => {
          await db!.insert(models).values({
            id,
            name: id,
            classes: ["seed"],
            numeratorClasses: ["seed"],
            denominatorClasses: ["seed"],
            area: "image",
            annotation: DEFAULT_MODEL_ANNOTATION,
          });
          throw new ExperimentNotFoundError(`Unknown experiment: ${id}`);
        },
      }),
    );

    const result = await executeWithRegistry("writes-then-fails", {}, registry);
    expect(failure(result).code).toBe("not_found");
    const rows = await (
      await database()
    )
      .select({ id: models.id })
      .from(models)
      .where(eq(models.id, id));
    expect(rows).toEqual([]);
  });

  test("a command commits only if its output satisfies the contract", async () => {
    const id = `invalid-output-${crypto.randomUUID()}`;
    const registry = registryOf(
      command({
        scopes: ["models"],
        transaction: "operation",
        name: "invalid-output",
        description: "Writes a row but violates the output contract",
        destructive: false,
        input: z.strictObject({}),
        output: z.null(),
        handler: async (_input, db) => {
          await db!.insert(models).values({
            id,
            name: id,
            classes: ["seed"],
            numeratorClasses: ["seed"],
            denominatorClasses: ["seed"],
            area: "image",
            annotation: DEFAULT_MODEL_ANNOTATION,
          });
          return "wrong" as unknown as null;
        },
      }),
    );
    const log = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        failure(await executeWithRegistry("invalid-output", {}, registry)).code,
      ).toBe("internal_error");
      const rows = await (
        await database()
      )
        .select({ id: models.id })
        .from(models)
        .where(eq(models.id, id));
      expect(rows).toEqual([]);
    } finally {
      log.mockRestore();
    }
  });

  test("a repeated command is refused by the record it would duplicate", async () => {
    const input = {
      name: `Twice ${crypto.randomUUID()}`,
      model: "seed-detector",
      inoculatedOn: "2026-09-01",
      treatments: [{ name: "T1", replicates: 1 }],
    };
    expect(
      (await executeAgentOperation("create-experiment", input, account)).ok,
    ).toBe(true);
    expect(
      await executeAgentOperation("create-experiment", input, account),
    ).toMatchObject({ ok: false, code: "conflict" });
  });
});

test("model commands roll back writes when their output contract fails", async () => {
  const id = `transaction-${crypto.randomUUID()}`;
  const original = await createModel({ id, name: id, classes: ["seed"] });
  const cases = [
    {
      name: "create-model",
      input: { id: `${id}-new`, name: `${id}-new`, classes: ["seed"] },
    },
    {
      name: "update-model-settings",
      input: {
        model: id,
        numeratorClasses: original.numeratorClasses,
        denominatorClasses: original.denominatorClasses,
        area: "dish",
        annotation: {
          ...original.annotation,
          instructions: "Changed instructions",
        },
      },
    },
    { name: "delete-model", input: { model: id } },
  ];
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    for (const { name, input } of cases) {
      const operation = agentOperations.get(name)!;
      let validatedOutput = false;
      const registry = registryOf({
        ...operation,
        output: z.unknown().refine(() => {
          validatedOutput = true;
          return false;
        }),
      });
      expect(
        failure(await executeWithRegistry(name, input, registry)).code,
      ).toBe("internal_error");
      expect(validatedOutput).toBe(true);
      expect(await readModel(`${id}-new`, await database())).toBeNull();
      expect(await readModel(id, await database())).toEqual(original);
    }
  } finally {
    log.mockRestore();
  }
});

test("queries and service-owned commands receive the acting account and no operation db", async () => {
  const handler = async (...args: unknown[]) => {
    expect(args).toEqual([{}, account]);
    return null;
  };
  const input = z.strictObject({});
  const output = z.null();
  const registry = registryOf(
    query({
      scopes: ["models"],
      name: "read",
      description: "Read",
      input,
      output,
      handler,
    }),
    command({
      scopes: ["models"],
      name: "stage",
      description: "Stage",
      transaction: "service",
      destructive: false,
      input,
      output,
      handler,
    }),
  );
  expect(await executeWithRegistry("read", {}, registry)).toEqual({
    ok: true,
    output: null,
  });
  expect(await executeWithRegistry("stage", {}, registry)).toEqual({
    ok: true,
    output: null,
  });
});

test("invalid annotation geometry in changeset-append returns invalid_request, not internal_error", async () => {
  const observed = await observeImages("Agent geometry validation", [
    "agent-geom-1",
  ]);
  const created = await executeAgentTool(
    "changeset-create",
    { model: observed.version.modelId, title: "Bad box" },
    account,
  );
  expect(created.ok).toBe(true);
  if (!created.ok) return;
  const { changesetId } = created.output as { changesetId: string };
  const appended = await executeAgentTool(
    "changeset-append",
    {
      changesetId,
      digest: observed.digests[0]!,
      baseRevisionId: null,
      ops: [
        {
          type: "add",
          box: {
            id: "oob",
            class: observed.version.classes[0]!,
            bbox: { x: 99999, y: 0, width: 4, height: 4 },
          },
        },
      ],
    },
    account,
  );
  expect(failure(appended).code).toBe("invalid_request");
  expect(failure(appended).message).toContain(
    "Bounding box exceeds image bounds",
  );
});
