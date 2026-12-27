import { expect, spyOn, test } from "bun:test";

import * as dbClient from "../infra/db/client";
import { transaction } from "../infra/db/client";
import { inferenceDemandChanged } from "../infra/demand";
import { refreshInferenceDemand, scanInferenceDemand } from "./demand";

const start = new Date("2031-01-01T00:00:00Z");
const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);

test("demand is scanned again after a committed change, not after a rollback", async () => {
  await scanInferenceDemand(start);
  expect(await refreshInferenceDemand(later(1))).toBe(false);

  await transaction(async (db) => {
    inferenceDemandChanged(db);
    // Nobody else can see the write yet, so a claim now must not use up its mark.
    expect(await refreshInferenceDemand(later(2))).toBe(false);
  });
  expect(await refreshInferenceDemand(later(3))).toBe(true);
  expect(await refreshInferenceDemand(later(4))).toBe(false);

  await expect(
    transaction(async (db) => {
      inferenceDemandChanged(db);
      throw new Error("rolled back");
    }),
  ).rejects.toThrow("rolled back");
  expect(await refreshInferenceDemand(later(5))).toBe(false);
});

test("an unchanged scan stands for thirty seconds and never vouches for an earlier time", async () => {
  // Advance past the earlier test's timestamp so the monotonic lastScan records this baseline.
  const base = later(10);
  const after = (seconds: number) => new Date(base.getTime() + seconds * 1000);
  await scanInferenceDemand(base);
  expect(await refreshInferenceDemand(after(29))).toBe(false);
  expect(await refreshInferenceDemand(after(30))).toBe(true);
  expect(await refreshInferenceDemand(after(59))).toBe(false);
  expect(await refreshInferenceDemand(after(29))).toBe(true);
});

test("concurrent refreshInferenceDemand calls coalesce into a single scan", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = dbClient.transaction;
  let calls = 0;
  const spy = spyOn(dbClient, "transaction").mockImplementation(
    async (work) => {
      calls += 1;
      started.resolve();
      await release.promise;
      return original(work);
    },
  );
  try {
    const first = refreshInferenceDemand(later(120));
    await started.promise;
    const second = refreshInferenceDemand(later(121));
    release.resolve();
    const results = await Promise.all([first, second]);
    expect(results).toEqual([true, true]);
    expect(calls).toBe(1);
    expect(await refreshInferenceDemand(later(122))).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test("an older slower scan never overwrites lastScan backward", async () => {
  const olderEntered = Promise.withResolvers<void>();
  const releaseOlder = Promise.withResolvers<void>();
  const original = dbClient.transaction;
  let calls = 0;
  const spy = spyOn(dbClient, "transaction").mockImplementation(
    async (work) => {
      const id = ++calls;
      if (id === 1) {
        olderEntered.resolve();
        await releaseOlder.promise;
      }
      return original(work);
    },
  );
  try {
    const older = scanInferenceDemand(later(200));
    await olderEntered.promise;
    await scanInferenceDemand(later(220));
    releaseOlder.resolve();
    await older;
    // If the older scan overwrote lastScan backward to 200, age at 235 would be 35s (>=30s).
    expect(await refreshInferenceDemand(later(235))).toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test("refreshInferenceDemand rescans when a demand change commits while an earlier scan is in flight", async () => {
  await scanInferenceDemand(later(300));
  const firstEntered = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const original = dbClient.transaction;
  let calls = 0;
  const spy = spyOn(dbClient, "transaction").mockImplementation(
    async (work) => {
      const id = ++calls;
      if (id === 1) {
        firstEntered.resolve();
        await releaseFirst.promise;
      }
      return original(work);
    },
  );
  try {
    const first = refreshInferenceDemand(later(340));
    await firstEntered.promise;
    // A write commits while the first scan is still running.
    await original(async (db) => {
      inferenceDemandChanged(db);
    });
    const second = refreshInferenceDemand(later(341));
    releaseFirst.resolve();
    const results = await Promise.all([first, second]);
    expect(results).toEqual([true, true]);
    expect(calls).toBe(2);
    expect(await refreshInferenceDemand(later(342))).toBe(false);
  } finally {
    spy.mockRestore();
  }
});
