import { expect, test } from "bun:test";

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
  await scanInferenceDemand(start);
  expect(await refreshInferenceDemand(later(29))).toBe(false);
  expect(await refreshInferenceDemand(later(30))).toBe(true);
  expect(await refreshInferenceDemand(later(59))).toBe(false);
  expect(await refreshInferenceDemand(later(29))).toBe(true);
});
