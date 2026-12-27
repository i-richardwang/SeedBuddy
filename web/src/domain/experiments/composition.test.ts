import { describe, expect, test } from "bun:test";

import {
  cellAbsence,
  cellValue,
  composition,
  compositionChanges,
} from "./composition";
import type { ExperimentRecords, Unit } from "./read-model";
import { sheetRows } from "./sheet";
import { resultSummary } from "./summary";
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

  test("two days that counted different classes are not compared", () => {
    const preUpgradeSown = {
      ...sown,
      numeratorClasses: ["ungerminated", "germinated", "dead"],
    };
    const days = [preUpgradeSown, grown, late];
    const base = records();
    const experiment: ExperimentRecords = {
      ...base,
      experiment: { ...base.experiment, measurement: fixedCount(100) },
      treatments: [
        { id: "t", name: "Treated", factor: null, note: "", position: 1 },
      ],
      units: [unit("a"), unit("b"), unit("c")],
      observations: days,
      manualReadings: [
        counted("a", preUpgradeSown, {
          ungerminated: 10,
          germinated: 0,
          dead: 0,
        }),
        counted("b", preUpgradeSown, {
          ungerminated: 10,
          germinated: 0,
          dead: 0,
        }),
        count("a", grown, 5),
        count("a", late, 8),
        count("c", late, 4),
      ],
    };
    const sheet = sheetRows(
      experiment,
      new Map([[preUpgradeSown.id, preUpgradeSown.numeratorClasses]]),
    );

    expect(composition(sheet, days, grown, "count")).toBeNull();
    expect(composition(sheet, days, grown, "rate")).toBeNull();
    expect(composition(sheet, days, late, "count")).toMatchObject({
      previousObservation: grown.id,
      stayed: [{ code: "A" }],
      joined: [{ unit: { code: "C" } }],
    });
    expect(composition(sheet, days, late, "rate")).toMatchObject({
      previousObservation: grown.id,
      stayed: [{ code: "A" }],
      joined: [{ unit: { code: "C" } }],
    });

    expect(compositionChanges(sheet, days, "count")).toEqual([
      null,
      null,
      { previousObservation: grown.id, left: 0, joined: 1 },
    ]);
    expect(compositionChanges(sheet, days, "rate")).toEqual([
      null,
      null,
      { previousObservation: grown.id, left: 0, joined: 1 },
    ]);

    const summary = resultSummary(experiment, sheet);
    expect(summary.cells[1]!.compositionChange).toEqual({
      count: null,
      rate: null,
    });
    expect(summary.cells[2]!.compositionChange).toEqual({
      count: { previousObservation: grown.id, left: 0, joined: 1 },
      rate: { previousObservation: grown.id, left: 0, joined: 1 },
    });
  });
});

describe("the changes of a whole summary", () => {
  test("are those each day has against its last measured day, in whatever order the days come", () => {
    const days = [late, sown, grown];
    const sheet = rows({
      observations: days,
      manualReadings: [
        count("a", sown, 5),
        count("b", sown, 6),
        count("a", late, 7),
        count("c", late, 8),
      ],
    });
    expect(compositionChanges(sheet, days, "count")).toEqual([
      { previousObservation: sown.id, left: 1, joined: 1 },
      null,
      null,
    ]);
    expect(composition(sheet, days, late, "count")).toMatchObject({
      previousObservation: sown.id,
      left: [{ unit: { code: "B" } }],
      joined: [{ unit: { code: "C" } }],
    });
  });

  test("cost one pass over a hundred units and half a year of days, most of them empty", () => {
    const days = Array.from({ length: 180 }, (_, at) => observation(at + 1));
    const units = Array.from({ length: 100 }, (_, at) => unit(`u${at}`));
    // A fifth of the days are counted, each for another choice of units.
    const manualReadings = days.flatMap((day, at) =>
      at % 5 === 0
        ? units
            .filter((_, place) => (place * 7 + at) % 11 < 6)
            .map(({ id }) => count(id, day, (at + 3) % 50))
        : [],
    );
    const base = records();
    const experiment = {
      ...base,
      experiment: { ...base.experiment, measurement: fixedCount(100) },
      treatments: [
        { id: "t", name: "Treated", factor: null, note: "", position: 1 },
      ],
      units,
      observations: days,
      manualReadings,
    };
    const sheet = sheetRows(experiment);
    const started = performance.now();
    const summary = resultSummary(experiment, sheet);
    const elapsed = performance.now() - started;

    // What each day should say, worked out from the counts alone.
    const countedOn = (at: number) =>
      new Set(
        sheet.flatMap(({ unit, cells }) =>
          cellValue(cells[at]!, "count") === null ? [] : [unit.id],
        ),
      );
    let previous: number | null = null;
    days.forEach((day, at) => {
      const now = countedOn(at);
      const { compositionChange, count: stated } = summary.cells[at]!;
      expect(stated?.n ?? 0).toBe(now.size);
      if (now.size === 0 || previous === null) {
        expect(compositionChange).toEqual({ count: null, rate: null });
      } else {
        const before = countedOn(previous);
        const change = {
          previousObservation: days[previous]!.id,
          left: [...before].filter((id) => !now.has(id)).length,
          joined: [...now].filter((id) => !before.has(id)).length,
        };
        expect(change.left + change.joined).toBeGreaterThan(0);
        expect(compositionChange).toEqual({ count: change, rate: change });
        expect(composition(sheet, days, day, "count")).toMatchObject({
          previousObservation: change.previousObservation,
          left: { length: change.left },
          joined: { length: change.joined },
        });
      }
      if (now.size > 0) previous = at;
    });
    // Looking every day up again for each day took more than half a second.
    expect(elapsed).toBeLessThan(200);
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
