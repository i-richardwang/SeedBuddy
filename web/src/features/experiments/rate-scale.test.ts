import { expect, test } from "bun:test";

import { buildRateScale } from "./rate-scale";

test("rates up to 100% share a quarter-step axis to 100%", () => {
  for (const reach of [0, 0.3, 0.99, 1]) {
    expect(buildRateScale(reach)).toEqual({
      top: 1,
      ticks: [0, 0.25, 0.5, 0.75, 1],
    });
  }
});

test("rates between 100% and 300% step in halves", () => {
  expect(buildRateScale(1.01)).toEqual({ top: 1.5, ticks: [0, 0.5, 1, 1.5] });
  expect(buildRateScale(3).ticks).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3]);
  expect(buildRateScale(2)).toEqual({ top: 2, ticks: [0, 0.5, 1, 1.5, 2] });
});

test("a missing or negative reach falls back to the plain 0–100% axis", () => {
  expect(buildRateScale(Number.NaN).top).toBe(1);
  expect(buildRateScale(-1).top).toBe(1);
});

test("large rates fit within six intervals and include the highest value", () => {
  expect(buildRateScale(9)).toEqual({ top: 10, ticks: [0, 2, 4, 6, 8, 10] });
  for (const reach of [3.01, 5.1, 32, 500, Number.MAX_VALUE]) {
    const { top, ticks } = buildRateScale(reach);
    expect(Number.isFinite(top)).toBe(true);
    expect(top).toBeGreaterThanOrEqual(reach);
    expect(ticks[0]).toBe(0);
    expect(ticks.at(-1)).toBe(top);
    expect(ticks.length).toBeLessThanOrEqual(7);
  }
});
