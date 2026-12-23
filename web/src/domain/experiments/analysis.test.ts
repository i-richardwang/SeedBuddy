import { describe, expect, test } from "bun:test";

import {
  type AnalysisFrame,
  analysisFrame,
  baselineDays,
  countUncertainty,
  dayAnalysis,
  unitAnalysis,
} from "./analysis";
import type { UnitDay } from "./cell-reading";
import type { CultureEvent } from "./culture-events";
import type { ExperimentObservation } from "./schema";
import { counted, event, observation, photograph } from "./testing";

const SOWN = ["ungerminated", "germinated", "dead"];
const days = [
  observation(1, SOWN),
  observation(2, ["germinated"]),
  observation(3, ["germinated"]),
];
const [day1, day2, day3] = days as [
  ExperimentObservation,
  ExperimentObservation,
  ExperimentObservation,
];
const frame = analysisFrame({ countsUnclear: false }, days);
const counting: AnalysisFrame = {
  ...frame,
  experiment: { countsUnclear: true },
};

const TALLIES: Record<string, number>[] = [
  { ungerminated: 20 },
  { ungerminated: 11, germinated: 8, dead: 1 },
  { ungerminated: 7, germinated: 12, dead: 1 },
];

function photographed(
  unclearOn: readonly ExperimentObservation[] = [],
): UnitDay[] {
  return days.map((observation, index) => ({
    observation,
    image: photograph("dish", observation, {
      detectionTally: TALLIES[index]!,
      unclear: unclearOn.includes(observation),
    }),
    manual: null,
  }));
}

function reasons(
  unit: readonly UnitDay[],
  events: readonly CultureEvent[] = [],
  against = frame,
) {
  return unit.map(
    (day) => dayAnalysis(events, day, against).exclusion?.reason ?? null,
  );
}

describe("why a unit's day stays out of the analysis", () => {
  test("nothing keeps a clear unit out", () => {
    expect(reasons(photographed())).toEqual([null, null, null]);
  });

  test("an unclear photograph takes out its own day and no other", () => {
    expect(reasons(photographed([day2]))).toEqual([null, "unclear", null]);
  });

  test("where the experiment counts unclear photographs, nothing", () => {
    expect(reasons(photographed([day2]), [], counting)).toEqual([
      null,
      null,
      null,
    ]);
  });

  test("a count entered by hand stands whatever the day's photograph shows", () => {
    const unit = photographed([day2]).map((day) =>
      day.observation === day2
        ? { ...day, manual: counted("dish", day2, { germinated: 9 }) }
        : day,
    );
    expect(dayAnalysis([], unit[1]!, frame)).toEqual({
      unfoundClasses: [],
      reading: { count: 9, source: "manual" },
      exclusion: null,
    });
  });

  test("an entered count that leaves out a class the day counts does not stand in for an unclear photograph", () => {
    const unit = photographed([day1]).map((day) =>
      day.observation === day1
        ? { ...day, manual: counted("dish", day1, { ungerminated: 20 }) }
        : day,
    );
    expect(dayAnalysis([], unit[0]!, frame).exclusion).toEqual({
      reason: "unclear",
    });
  });

  test("a day with no photograph keeps nothing out", () => {
    const missing = photographed().map((day) =>
      day.observation === day2 ? { ...day, image: null } : day,
    );
    expect(reasons(missing)).toEqual([null, null, null]);
  });

  test("a day an event takes out names the event, unclear or not", () => {
    const contaminated = event("contaminated", day2);
    const unit = photographed([day1, day3]);
    expect(reasons(unit, [contaminated])).toEqual([
      "unclear",
      "event",
      "event",
    ]);
    expect(dayAnalysis([contaminated], unit[2]!, frame).exclusion).toEqual({
      reason: "event",
      event: contaminated,
    });
  });
});

function baselineOf(
  unit: readonly UnitDay[],
  baseline: string | null = null,
  events: readonly CultureEvent[] = [],
) {
  return unitAnalysis({ events, baseline }, unit, frame).baseline;
}

describe("what a unit's rates are taken over", () => {
  test("nothing before any observation", () => {
    expect(unitAnalysis({ events: [], baseline: null }, [], frame)).toEqual({
      days: [],
      baseline: null,
    });
  });

  test("its count on the first observation", () => {
    expect(baselineOf(photographed())).toEqual({
      observation: day1.id,
      count: 20,
      source: "detection",
      gap: null,
      named: false,
      wanted: false,
    });
  });

  test("no number where the first photograph is unclear", () => {
    expect(baselineOf(photographed([day1]))).toEqual({
      observation: day1.id,
      count: null,
      source: null,
      gap: "unclear",
      named: false,
      wanted: true,
    });
  });

  test("the observation the unit names, counted over the classes the first observation counts", () => {
    expect(baselineOf(photographed([day1]), day2.id)).toEqual({
      observation: day2.id,
      count: 20,
      source: "detection",
      gap: null,
      named: true,
      wanted: false,
    });
  });

  test("an entered count on the day named gives it only where it answers those classes", () => {
    const entered = (tally: Record<string, number>) =>
      photographed([day1, day2]).map((day) =>
        day.observation === day2
          ? { ...day, manual: counted("dish", day2, tally) }
          : day,
      );
    // Partial manual count falls back to the unclear image; complete count succeeds.
    expect(baselineOf(entered({ germinated: 8 }), day2.id)?.count).toBe(null);
    expect(
      baselineOf(entered({ ungerminated: 10, germinated: 8, dead: 1 }), day2.id)
        ?.count,
    ).toBe(19);
  });

  test("says why it has no number, and is wanted only where a rate waits on it", () => {
    const gap = (unit: UnitDay[], events: CultureEvent[] = []) => {
      const { gap, wanted } = baselineOf(unit, null, events)!;
      return [gap, wanted];
    };
    const unread = photographed().map((day) =>
      day.observation === day1 ? { ...day, image: null } : day,
    );
    expect(gap(unread)).toEqual(["unread", true]);
    // No later days have readings, so no rate depends on the baseline.
    expect(gap(unread.map((day) => ({ ...day, image: null })))).toEqual([
      "unread",
      false,
    ]);
    // Excluded from day 1, so no later day needs a rate.
    expect(gap(photographed(), [event("contaminated", day1)])).toEqual([
      "event",
      false,
    ]);
  });

  test("each day says what it would give, were the unit to name it", () => {
    const offered = baselineDays([], photographed([day1]), frame);
    expect([...offered.keys()]).toEqual(days.map((day) => day.id));
    expect(offered.get(day1.id)).toMatchObject({ count: null, gap: "unclear" });
    expect(offered.get(day2.id)).toMatchObject({ count: 20, gap: null });
    expect(offered.get(day3.id)).toMatchObject({ count: 20, gap: null });
  });
});

describe("a unit's rate on a day", () => {
  const rates = (unit: readonly UnitDay[], baseline: string | null = null) =>
    unitAnalysis({ events: [], baseline }, unit, frame).days.map(
      (day) => day.rate,
    );

  test("is the day's count over the first day's, and none on the first", () => {
    expect(rates(photographed())).toEqual([null, 0.4, 0.6]);
  });

  test("an unclear day between two clear ones loses only its own", () => {
    expect(rates(photographed([day2]))).toEqual([null, null, 0.6]);
  });

  test("an unclear first day leaves the unit without rates until it names another", () => {
    expect(rates(photographed([day1]))).toEqual([null, null, null]);
    expect(rates(photographed([day1]), day2.id)).toEqual([null, null, 0.6]);
  });

  test("zero is preserved and rates only follow the effective baseline", () => {
    const unit = photographed();
    expect(rates(unit, day3.id)).toEqual([null, null, null]);
    const empty = unit.map((day, i) =>
      i === 0 ? { ...day, image: { ...day.image!, detectionTally: {} } } : day,
    );
    expect(baselineOf(empty)).toMatchObject({
      gap: "zero",
      count: 0,
      wanted: true,
    });
    expect(rates(empty)).toEqual([null, null, null]);
    const small = unit.map((day, i) =>
      i === 0
        ? {
            ...day,
            image: { ...day.image!, detectionTally: { ungerminated: 4 } },
          }
        : day,
    );
    expect(rates(small)).toEqual([null, 2, 3]);
  });

  test("a day keeps its reading and exclusion beside its rate", () => {
    const [, second] = unitAnalysis(
      { events: [], baseline: null },
      photographed([day2]),
      frame,
    ).days;
    expect(second).toEqual({
      ...dayAnalysis([], photographed([day2])[1]!, frame),
      rate: null,
      countDrop: null,
    });
  });
});

describe("a count below the one before it", () => {
  function counts(
    values: readonly (number | null)[],
    classes: readonly string[][] = values.map(() => ["germinated"]),
    unclearOn: readonly number[] = [],
  ) {
    const observed = values.map((_, index) =>
      observation(index + 1, classes[index]),
    );
    const unit = values.map((value, index) => ({
      observation: observed[index]!,
      image:
        value === null
          ? null
          : photograph("dish", observed[index]!, {
              detectionTally: Object.fromEntries([
                [classes[index]![0]!, value],
              ]),
              unclear: unclearOn.includes(index),
            }),
      manual: null,
    }));
    return unitAnalysis(
      { events: [], baseline: null },
      unit,
      analysisFrame({ countsUnclear: false }, observed),
    ).days;
  }
  const drops = (...args: Parameters<typeof counts>) =>
    counts(...args).map(({ countDrop }) => countDrop);

  test("names the day it fell from and leaves the count and the rate alone", () => {
    const [, , fallen] = counts([10, 22, 18]);
    expect(fallen).toMatchObject({
      reading: { count: 18 },
      rate: 1.8,
      countDrop: { previousCount: 22, previousObservation: "day-2" },
    });
    expect(drops([10, 10, 12])).toEqual([null, null, null]);
  });

  test("is measured from the last valid day, past empty and excluded ones", () => {
    expect(drops([22, null, 18])).toEqual([
      null,
      null,
      { previousCount: 22, previousObservation: "day-1" },
    ]);
    expect(drops([20, 30, 25], undefined, [1])).toEqual([null, null, null]);
    expect(drops([20, 10, 25], undefined, [1])).toEqual([null, null, null]);
  });

  test("is measured between neighbours, so a recovery is not flagged again", () => {
    expect(drops([22, 18, 20])).toEqual([
      null,
      { previousCount: 22, previousObservation: "day-1" },
      null,
    ]);
  });

  test("means nothing between different classes, or where seeds leave the class as they germinate", () => {
    expect(drops([22, 18], [["germinated", "dead"], ["germinated"]])).toEqual([
      null,
      null,
    ]);
    expect(drops([22, 18], [["ungerminated"], ["ungerminated"]])).toEqual([
      null,
      null,
    ]);
    const sown = ["ungerminated", "germinated"];
    expect(drops([22, 18], [sown, sown])[1]).not.toBeNull();
  });
});

describe("how sure the counted detection was", () => {
  const uncertainty = { boxes: 20, lowConfidenceCount: 3, minScore: 0.31 };
  const read = (
    overrides: Parameters<typeof photograph>[2],
    manual: UnitDay["manual"] = null,
  ) => {
    const image = photograph("dish", day2, {
      detectionTally: { germinated: 8 },
      uncertainty,
      ...overrides,
    });
    return countUncertainty(
      dayAnalysis([], { observation: day2, image, manual }, frame),
      image,
    );
  };

  test("matters only while an analyzed photo supplies a count that stands", () => {
    expect(read({})).toEqual(uncertainty);
    expect(read({}, counted("dish", day2, { germinated: 9 }))).toBeNull();
    expect(
      read({ state: "reviewed", annotationTally: { germinated: 8 } }),
    ).toBeNull();
    expect(read({ unclear: true })).toBeNull();
    expect(read({ uncertainty: null })).toBeNull();
    expect(
      read({ uncertainty: { ...uncertainty, lowConfidenceCount: 0 } }),
    ).toBeNull();
  });
});
