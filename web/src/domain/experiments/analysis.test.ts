import { describe, expect, test } from "bun:test";

import {
  type AnalysisFrame,
  analysisFrame,
  countUncertainty,
  dayAnalysis,
  denominatorDays,
  denominatorGap,
  unitAnalysis,
} from "./analysis";
import type { UnitDay } from "./cell-reading";
import type { CultureEvent } from "./culture-events";
import type { Measurement } from "./measurement";
import type { DesignObservation } from "./read-model";
import type { ExperimentObservation } from "./schema";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  sameDay,
} from "./testing";

const SOWN = ["ungerminated", "germinated", "dead"];
const GERMINATION = measuredDay(["germinated"], SOWN);
const days = [observation(1), observation(2), observation(3)];
const [day1, day2, day3] = days as [
  DesignObservation,
  DesignObservation,
  DesignObservation,
];
const measuring = (measurement: Measurement) =>
  analysisFrame({ countsUnclear: false, measurement }, days);
const frame = measuring(GERMINATION);
const counting: AnalysisFrame = {
  ...frame,
  experiment: { countsUnclear: true, measurement: GERMINATION },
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

  test("an entered count that leaves out a counted class does not stand in for an unclear photograph", () => {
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
  events: CultureEvent[] = [],
) {
  return unitAnalysis({ events, baseline, initialCount: null }, unit, frame)
    .baseline;
}

describe("what a unit's rates are taken over", () => {
  test("nothing before any observation", () => {
    expect(
      unitAnalysis(
        { events: [], baseline: null, initialCount: null },
        [],
        frame,
      ),
    ).toEqual({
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

  test("the observation the unit names, counted over the same denominator classes", () => {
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
    const offered = denominatorDays([], photographed([day1]), frame);
    expect([...offered.keys()]).toEqual(days.map((day) => day.id));
    expect(offered.get(day1.id)).toMatchObject({ count: null, gap: "unclear" });
    expect(offered.get(day2.id)).toMatchObject({ count: 20, gap: null });
    expect(offered.get(day3.id)).toMatchObject({ count: 20, gap: null });
  });
});

describe("a unit's rate on a day", () => {
  const rates = (unit: readonly UnitDay[], baseline: string | null = null) =>
    unitAnalysis(
      { events: [], baseline, initialCount: null },
      unit,
      frame,
    ).days.map((day) => day.rate);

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
      { events: [], baseline: null, initialCount: null },
      photographed([day2]),
      frame,
    ).days;
    expect(second).toEqual({
      ...dayAnalysis([], photographed([day2])[1]!, frame),
      denominator: {
        observation: day1.id,
        count: 20,
        source: "detection",
        gap: null,
      },
      rate: null,
      countDrop: null,
    });
  });
});

describe("a unit whose initial count is set up", () => {
  const over = (
    initialCount: number | null,
    unit: readonly UnitDay[] = photographed(),
    events: CultureEvent[] = [],
  ) =>
    unitAnalysis(
      { events, baseline: null, initialCount },
      unit,
      measuring(fixedCount(50)),
    );

  test("has a rate on every valid day, the first among them", () => {
    const first = photographed().map((day) =>
      day.observation === day1
        ? { ...day, manual: counted("dish", day1, { germinated: 5 }) }
        : day,
    );
    expect(over(null, first).days.map((day) => day.rate)).toEqual([
      0.1, 0.16, 0.24,
    ]);
    expect(over(null, first.slice(0, 1)).days[0]!.rate).toBe(0.1);
  });

  test("divides by its own count where it has one", () => {
    expect(over(40).days.map((day) => day.rate)).toEqual([0, 0.2, 0.3]);
    expect(over(40).baseline).toEqual({
      observation: null,
      count: 40,
      source: "fixed",
      gap: null,
      named: true,
      wanted: false,
    });
    expect(over(null).baseline).toMatchObject({ count: 50, named: false });
  });

  test("knows it before anything is observed, and ignores a baseline day", () => {
    expect(over(null, []).baseline).toMatchObject({ count: 50 });
    expect(
      unitAnalysis(
        { events: [], baseline: day3.id, initialCount: null },
        photographed(),
        measuring(fixedCount(50)),
      ).days.map((day) => day.rate),
    ).toEqual([0, 0.16, 0.24]);
    expect(
      denominatorDays([], photographed(), measuring(fixedCount(50))).size,
    ).toBe(0);
  });

  test("still leaves out the days that are out of the analysis", () => {
    const unit = photographed([day2]);
    const { days, baseline } = over(null, unit, [event("contaminated", day3)]);
    expect(days.map((day) => day.rate)).toEqual([0, null, null]);
    expect(days.map(denominatorGap)).toEqual([null, null, null]);
    expect(baseline).toMatchObject({ wanted: false });
  });
});

describe("a proportion of what is visible that day", () => {
  const visible = (unit: readonly UnitDay[], classes = SOWN) =>
    unitAnalysis(
      { events: [], baseline: day3.id, initialCount: 40 },
      unit,
      measuring(sameDay(["germinated"], classes)),
    );

  test("divides each day by its own total, and shares no baseline", () => {
    const { days, baseline } = visible(photographed());
    expect(days.map((day) => day.rate)).toEqual([0, 0.4, 0.6]);
    expect(days.map((day) => day.denominator?.observation)).toEqual([
      day1.id,
      day2.id,
      day3.id,
    ]);
    expect(baseline).toBeNull();
  });

  test("is there from a single photograph", () => {
    expect(visible(photographed().slice(1, 2)).days[0]!.rate).toBe(0.4);
  });

  test("an unclear day has none, and the days around it keep theirs", () => {
    expect(visible(photographed([day2])).days.map((day) => day.rate)).toEqual([
      0,
      null,
      0.6,
    ]);
  });

  test("a day where nothing is visible says so", () => {
    const [day] = visible([
      {
        observation: day1,
        image: photograph("dish", day1, { detectionTally: {} }),
        manual: null,
      },
    ]).days;
    expect(day).toMatchObject({ reading: { count: 0 }, rate: null });
    expect(denominatorGap(day!)).toBe("zero");
  });

  test("never divides a count from one source by a total from another", () => {
    const unit = photographed().map((day) =>
      day.observation === day2
        ? { ...day, manual: counted("dish", day2, { germinated: 30 }) }
        : day,
    );
    // 30 by hand over the 20 the photograph shows would be 150%.
    expect(visible(unit).days[1]).toMatchObject({
      reading: { count: 8, source: "detection" },
      denominator: { count: 20, source: "detection" },
      rate: 0.4,
    });
  });
});

describe("a count below the one before it", () => {
  function counts(
    values: readonly (number | null)[],
    classes: string[] = ["germinated"],
    unclearOn: readonly number[] = [],
  ) {
    const observed = values.map((_, index) => observation(index + 1));
    const unit = values.map((value, index) => ({
      observation: observed[index]!,
      image:
        value === null
          ? null
          : photograph("dish", observed[index]!, {
              detectionTally: { [classes[0]!]: value },
              unclear: unclearOn.includes(index),
            }),
      manual: null,
    }));
    return unitAnalysis(
      { events: [], baseline: null, initialCount: null },
      unit,
      analysisFrame(
        { countsUnclear: false, measurement: measuredDay(classes, classes) },
        observed,
      ),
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

  test("means nothing where seeds leave the counted class as they germinate", () => {
    expect(drops([22, 18], ["ungerminated"])).toEqual([null, null]);
    expect(drops([22, 18], ["ungerminated", "germinated"])[1]).not.toBeNull();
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
