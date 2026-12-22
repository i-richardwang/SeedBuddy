import { expect, test } from "bun:test";

import type { ModelArea } from "../../domain/models/area";
import type { VersionComparison } from "../../domain/models/read-model";
import { modelRefreshInterval } from "./model-progress";

type Detail = Parameters<typeof modelRefreshInterval>[0];
type Sample = Extract<Detail, { tab: "samples" }>["samples"][number];

const comparison = (read: number): VersionComparison => ({
  currentVersionId: null,
  heldOut: 2,
  candidate: { read, failed: 0 },
  current: null,
  scored: read,
  accuracy: null,
});

test("the versions tab asks while training or a comparison is unfinished", () => {
  const versions = ({
    active = null,
    read = 2,
    retiredAt = null,
  }: {
    active?: object | null;
    read?: number;
    retiredAt?: string | null;
  } = {}): Detail => ({
    tab: "versions",
    training: { active },
    versions: [
      { version: { artifact: null, retiredAt: null }, comparison: null },
      { version: { artifact: {}, retiredAt }, comparison: comparison(read) },
    ],
  });
  expect(modelRefreshInterval(versions(), null)).toBeNull();
  expect(modelRefreshInterval(versions({ active: {} }), null)).toBe(10_000);
  expect(modelRefreshInterval(versions({ read: 1 }), null)).toBe(10_000);
  expect(
    modelRefreshInterval(versions({ read: 1, retiredAt: "2026-08-01" }), null),
  ).toBeNull();
  // The open version dialog is read more closely, until its readings are in.
  expect(modelRefreshInterval(versions(), comparison(1))).toBe(5_000);
  expect(modelRefreshInterval(versions(), comparison(2))).toBeNull();
});

test("the samples tab asks while a dish or a reading is on its way", () => {
  const settled: Sample = {
    dishStatus: "detected",
    inferenceStatus: "succeeded",
    state: "detected",
    detectionCount: 1,
  };
  const samples = (
    sample: Partial<Sample>,
    {
      area = "image",
      currentVersionId = "v1",
    }: { area?: ModelArea; currentVersionId?: string | null } = {},
  ): Detail => ({
    tab: "samples",
    model: { area },
    currentVersionId,
    samples: [settled, { ...settled, ...sample }],
  });
  const unread = { inferenceStatus: null, detectionCount: null };
  const cases: [string, Detail, number | null][] = [
    ["settled", samples({}), null],
    ["failed", samples({ inferenceStatus: "failed" }), null],
    ["queued", samples({ inferenceStatus: "queued" }), 10_000],
    ["running", samples({ inferenceStatus: "running" }), 10_000],
    ["not yet queued", samples(unread), 10_000],
    ["reviewed", samples({ ...unread, state: "reviewed" }), null],
    ["no version", samples(unread, { currentVersionId: null }), null],
    [
      "dish pending",
      samples({ dishStatus: "pending" }, { area: "dish" }),
      5_000,
    ],
    ["dish unused", samples({ dishStatus: "pending" }), null],
  ];
  for (const [name, shown, interval] of cases)
    expect(modelRefreshInterval(shown, null), name).toBe(interval);
});

test("the review tab asks while an agent works, and experiments never", () => {
  const review = (activeRuns: object[]) =>
    modelRefreshInterval({ tab: "review", activeRuns }, null);
  expect(review([])).toBeNull();
  expect(review([{}])).toBe(10_000);
  expect(modelRefreshInterval({ tab: "experiments" }, null)).toBeNull();
});
