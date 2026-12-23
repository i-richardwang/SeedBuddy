import { describe, expect, test } from "bun:test";

import { cellAbsence, composition } from "./composition";
import type { ExperimentRecords, Unit } from "./read-model";
import { sheetRows } from "./sheet";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
} from "./testing";

const [sown, grown, late] = [observation(1), observation(2), observation(3)];

const unit = (id: string, events: Unit["events"] = []): Unit => ({
  id,
  code: id.toUpperCase(),
  treatment: "t",
  events,
  baseline: null,
  initialCount: null,
});

function rows(overrides: Partial<ExperimentRecords>) {
  const base = records();
  return sheetRows({
    ...base,
    experiment: { ...base.experiment, measurement: fixedCount(100) },
    treatments: [
      { id: "t", name: "Treated", factor: null, note: "", position: 1 },
    ],
    units: [unit("a"), unit("b"), unit("c")],
    observations: [sown, grown, late],
    ...overrides,
  });
}

const count = (id: string, day: typeof sown, germinated: number) =>
  counted(id, day, { germinated });

describe("comparing a treatment's units with its last measured day", () => {
  test("a poor unit that leaves lifts the mean though no unit changed", () => {
    const found = composition(
      rows({
        units: [unit("a"), unit("b"), unit("c", [event("contaminated", late)])],
        manualReadings: [
          count("a", grown, 80),
          count("b", grown, 90),
          count("c", grown, 10),
          count("a", late, 80),
          count("b", late, 90),
          count("c", late, 12),
        ],
      }),
      [sown, grown, late],
      late,
      "rate",
    )!;
    expect(found.previousObservation).toBe(grown.id);
    expect(found.previous.n).toBe(3);
    expect(found.previous.mean).toBeCloseTo(0.6);
    expect(found.current.n).toBe(2);
    expect(found.current.mean).toBeCloseTo(0.85);
    expect(found.matched!.previous).toEqual(found.matched!.current);
    expect(found.stayed.map(({ code }) => code)).toEqual(["A", "B"]);
    expect(found.joined).toEqual([]);
    expect(found.left).toEqual([
      {
        unit: { id: "c", code: "C" },
        absence: {
          reason: "excluded",
          exclusion: expect.objectContaining({ reason: "event" }),
        },
      },
    ]);
  });

  test("a unit that joins brings the reason it was missing before", () => {
    const found = composition(
      rows({
        images: [
          photograph("b", grown, {
            unclear: true,
            detectionTally: { germinated: 5 },
          }),
          photograph("c", grown, { state: "pending" }),
        ],
        manualReadings: [
          count("a", grown, 10),
          count("a", late, 20),
          count("b", late, 30),
          count("c", late, 40),
        ],
      }),
      [sown, grown, late],
      late,
      "count",
    )!;
    expect(found.left).toEqual([]);
    expect(
      found.joined.map(({ unit, absence }) => [unit.code, absence.reason]),
    ).toEqual([
      ["B", "excluded"],
      ["C", "unread"],
    ]);
    expect(found.matched).toEqual({
      previous: { n: 1, mean: 10, sd: null, se: null },
      current: { n: 1, mean: 20, sd: null, se: null },
    });
  });

  test("a day nobody read is passed over for the last one with a value", () => {
    const manualReadings = [count("a", sown, 5), count("a", late, 9)];
    const days = [sown, grown, late];
    const sheet = rows({ manualReadings });
    expect(composition(sheet, days, late, "count")).toMatchObject({
      previousObservation: sown.id,
      stayed: [{ code: "A" }],
      left: [],
      joined: [],
    });
    expect(composition(sheet, days, grown, "count")).toBeNull();
    expect(composition(sheet, days, sown, "count")).toBeNull();
  });

  test("two days without a unit in common have nothing matched", () => {
    const found = composition(
      rows({ manualReadings: [count("a", grown, 5), count("b", late, 9)] }),
      [sown, grown, late],
      late,
      "count",
    )!;
    expect(found.matched).toBeNull();
    expect(found.left).toEqual([
      { unit: { id: "a", code: "A" }, absence: { reason: "unrecorded" } },
    ]);
    expect(found.joined).toHaveLength(1);
  });
});

test("every unit without a value says why, and one with a value says nothing", () => {
  const base = records();
  const sheet = rows({
    experiment: { ...base.experiment, measurement: measuredDay() },
    units: [unit("a"), unit("b"), unit("c"), unit("d")],
    images: [
      photograph("a", sown, { detectionTally: { ungerminated: 10 } }),
      photograph("a", grown, { detectionTally: { germinated: 4 } }),
      photograph("b", grown, { detectionTally: { germinated: 4 } }),
      photograph("c", grown, { state: "failed" }),
    ],
  });
  const why = (measure: "count" | "rate") =>
    sheet.map(({ unit, cells }) => [
      unit.id,
      ...cells
        .slice(0, 2)
        .map((cell) => cellAbsence(cell, measure)?.reason ?? null),
    ]);
  expect(why("count")).toEqual([
    ["a", null, null],
    ["b", "unrecorded", null],
    ["c", "unrecorded", "unread"],
    ["d", "unrecorded", "unrecorded"],
  ]);
  expect(why("rate")).toEqual([
    ["a", "before_baseline", null],
    ["b", "unrecorded", "no_denominator"],
    ["c", "unrecorded", "unread"],
    ["d", "unrecorded", "unrecorded"],
  ]);
});
