import { expect, test } from "bun:test";

import { queryBatches } from "./client";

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
