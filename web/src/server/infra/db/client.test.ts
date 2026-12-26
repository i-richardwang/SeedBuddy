import { randomUUID } from "node:crypto";

import { expect, spyOn, test } from "bun:test";
import { eq, sql } from "drizzle-orm";

import { SEED_DETECTOR } from "../../../domain/models/builtins";
import { lockImage } from "../../images/lock";
import { lockDetection } from "../../inference/lock";
import { lockModelWeights } from "../../models/publication";
import {
  afterCommit,
  database,
  inTransaction,
  queryBatches,
  transaction,
} from "./client";
import { ADVISORY_LOCK_CLASS, lockUnitRows } from "./locks";
import { models } from "./schema";

test("query batches preserve order and never emit an empty statement", () => {
  for (const count of [0, 1, 500, 501, 1000]) {
    const rows = Array.from({ length: count }, (_, index) => index);
    const batches = [...queryBatches(rows)];
    expect(batches.flat()).toEqual(rows);
    expect(batches).toHaveLength(Math.ceil(count / 500));
    expect(
      batches.every((batch) => batch.length > 0 && batch.length <= 500),
    ).toBe(true);
  }
});

test("the process database opens lazily, shares concurrent initialization, retries failures, and closes once", async () => {
  // Run in a child process to test the global handle without replacing the test suite's database.
  const process = Bun.spawn({
    cmd: [
      Bun.which("bun")!,
      "--eval",
      `
        const { configureDatabase, database, closeDatabase } = await import("./src/server/infra/db/client.ts");
        let opened = 0;
        let closed = 0;
        configureDatabase(async () => {
          if (++opened === 1) throw new Error("connection unavailable");
          return { db: {}, migrate: async () => {}, close: async () => { closed++; } };
        });
        const lazy = opened === 0;
        let retried = false;
        try { await database(); } catch { retried = true; }
        const [first, second] = await Promise.all([database(), database()]);
        await closeDatabase();
        await closeDatabase();
        const next = await database();
        await closeDatabase();
        console.log(JSON.stringify({ lazy, retried, shared: first === second, reopened: next !== first, opened, closed }));
      `,
    ],
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  expect(JSON.parse(stdout)).toEqual({
    lazy: true,
    retried: true,
    shared: true,
    reopened: true,
    opened: 3,
    closed: 2,
  });
});

test("afterCommit isolates failing callbacks without skipping later ones or rejecting a committed transaction", async () => {
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const ran: string[] = [];
  try {
    const result = await transaction(async (tx) => {
      afterCommit(tx, () => {
        ran.push("first");
        throw new Error("callback boom");
      });
      afterCommit(tx, () => {
        ran.push("second");
      });
      return "ok";
    });
    expect(result).toBe("ok");
    expect(ran).toEqual(["first", "second"]);
    expect(errors).toHaveBeenCalledTimes(1);
  } finally {
    errors.mockRestore();
  }
});

test("afterCommit respects savepoint and outer transaction rollbacks", async () => {
  const ran: string[] = [];
  await transaction(async (tx) => {
    afterCommit(tx, () => ran.push("outer"));
    await tx
      .transaction(async (nested) => {
        afterCommit(nested, () => ran.push("aborted-savepoint"));
        throw new Error("savepoint failed");
      })
      .catch(() => {});
    await tx.transaction(async (nested) => {
      afterCommit(nested, () => ran.push("committed-savepoint"));
    });
  });
  expect(ran).toEqual(["outer", "committed-savepoint"]);

  ran.length = 0;
  await expect(
    transaction(async (tx) => {
      await tx.transaction(async (nested) => {
        afterCommit(nested, () => ran.push("outer-aborted"));
      });
      throw new Error("outer failed");
    }),
  ).rejects.toThrow("outer failed");
  expect(ran).toEqual([]);
});

test("inTransaction opens a real transaction when given the root database handle", async () => {
  const db = await database();
  const modelId = `root-tx-${randomUUID()}`;
  const ran: string[] = [];
  await expect(
    inTransaction(db, async (tx) => {
      await tx.insert(models).values({
        id: modelId,
        name: modelId,
        classes: ["seed"],
        numeratorClasses: ["seed"],
        denominatorClasses: ["seed"],
        area: "image",
        annotation: SEED_DETECTOR.annotation,
      });
      afterCommit(tx, () => ran.push("should-not-run"));
      throw new Error("rollback root handle");
    }),
  ).rejects.toThrow("rollback root handle");
  expect(ran).toEqual([]);
  expect(
    await db
      .select({ id: models.id })
      .from(models)
      .where(eq(models.id, modelId)),
  ).toEqual([]);

  await inTransaction(db, async (tx) => {
    afterCommit(tx, () => ran.push("committed"));
  });
  expect(ran).toEqual(["committed"]);
});

test("advisory locks acquire disjoint two-argument class IDs", async () => {
  const key = "a".repeat(64);
  const locks = await transaction(async (tx) => {
    await lockUnitRows(tx);
    await lockImage(key, tx);
    await lockDetection(key, "version-1", tx);
    await lockModelWeights("model-weights/abc", tx);
    return tx
      .select({
        classid: sql<number>`classid::int4`,
        objsubid: sql<number>`objsubid::int4`,
      })
      .from(sql`pg_locks`)
      .where(sql`locktype = 'advisory' and granted`)
      .orderBy(sql`classid::int4`);
  });
  expect(locks).toEqual([
    { classid: ADVISORY_LOCK_CLASS.experimentUnits, objsubid: 2 },
    { classid: ADVISORY_LOCK_CLASS.images, objsubid: 2 },
    { classid: ADVISORY_LOCK_CLASS.inference, objsubid: 2 },
    { classid: ADVISORY_LOCK_CLASS.modelWeights, objsubid: 2 },
  ]);
});
