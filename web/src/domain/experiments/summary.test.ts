import { describe, expect, test } from "bun:test";

import type { ExperimentRecords } from "./read-model";
import { experimentResult } from "./result";
import type { Experiment } from "./schema";
import { statistic } from "./statistic";
import { summaryCell } from "./summary";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
  sameDay,
} from "./testing";

const experiment: Experiment = {
  id: "experiment",
  name: "Summary",
  modelId: "seed-detector",
  pinnedVersionId: null,
  archivedAt: null,
  plantMaterial: "",
  explantType: "",
  baseMedium: "",
  notes: "",
  inoculatedOn: "2026-08-01",
  countsUnclear: false,
  measurement: measuredDay(),
  createdAt: "2026-08-01T00:00:00.000Z",
};

const sown = observation(1);
const grown = observation(2);

const DISHES = [
  photograph("a", sown, { detectionTally: { ungerminated: 10 } }),
  photograph("b", sown, { detectionTally: { ungerminated: 20 } }),
  photograph("c", sown, { detectionTally: { ungerminated: 40 } }),
  photograph("a", grown, {
    detectionTally: { ungerminated: 5, germinated: 5 },
  }),
  photograph("b", grown, {
    detectionTally: { ungerminated: 5, germinated: 15 },
  }),
  photograph("c", grown, { detectionTally: { germinated: 40 } }),
];

function scenario(
  overrides: Partial<ExperimentRecords> = {},
): ExperimentRecords {
  return records({
    experiment,
    treatments: [
      { id: "t", name: "Treated", factor: null, note: "", position: 1 },
      { id: "c", name: "Control", factor: null, note: "", position: 2 },
    ],
    units: [
      {
        id: "a",
        code: "T-1",
        treatment: "t",
        events: [],
        baseline: null,
        initialCount: null,
      },
      {
        id: "b",
        code: "T-2",
        treatment: "t",
        events: [],
        baseline: null,
        initialCount: null,
      },
      {
        id: "c",
        code: "T-3",
        treatment: "t",
        events: [],
        baseline: null,
        initialCount: null,
      },
      {
        id: "k",
        code: "C-1",
        treatment: "c",
        events: [],
        baseline: null,
        initialCount: null,
      },
    ],
    observations: [sown, grown],
    images: DISHES,
    manualReadings: [],
    ...overrides,
  });
}

const summaryOf = (records: ExperimentRecords) =>
  experimentResult(records).summary;

describe("a statistic", () => {
  test("is nothing over no values", () => {
    expect(statistic([])).toBeNull();
  });

  test("a single value has a mean and no spread", () => {
    expect(statistic([0.5])).toEqual({ n: 1, mean: 0.5, sd: null, se: null });
  });

  test("spreads by the sample standard deviation", () => {
    const stat = statistic([2, 4, 4, 4, 5, 5, 7, 9]);
    expect(stat?.n).toBe(8);
    expect(stat?.mean).toBe(5);
    expect(stat?.sd).toBeCloseTo(2.138, 3);
    expect(stat?.se).toBeCloseTo(0.756, 3);
  });
});

describe("the summary by treatment", () => {
  test("has a cell for every treatment on every observation, treatments in the design's order", () => {
    const summary = summaryOf(scenario());
    expect(summary.rateKind).toBe("rate");
    expect(
      summary.cells.map(
        ({ treatment, observation }) => `${treatment}/${observation}`,
      ),
    ).toEqual(["t/day-1", "t/day-2", "c/day-1", "c/day-2"]);
  });

  test("summarises the counts of the first observation, which has no rate", () => {
    const first = summaryCell(summaryOf(scenario()), "t", sown.id)!;
    expect(first.count).toEqual({ n: 3, mean: 0, sd: 0, se: 0 });
    expect(first.rate).toBeNull();
  });

  test("rates a later day against each unit's own first count, then averages the rates", () => {
    const later = summaryCell(summaryOf(scenario()), "t", grown.id)!;
    expect(later.count).toEqual({
      n: 3,
      mean: 20,
      sd: expect.closeTo(18.028, 3),
      se: expect.closeTo(10.408, 3),
    });
    expect(later.rate?.n).toBe(3);
    expect(later.rate?.mean).toBe(0.75);
    expect(later.rate?.sd).toBe(0.25);
  });

  test("a treatment with nothing read has an empty cell", () => {
    const control = summaryCell(summaryOf(scenario()), "c", grown.id)!;
    expect(control).toEqual({
      treatment: "c",
      observation: grown.id,
      count: null,
      rate: null,
      compositionChange: { count: null, rate: null },
    });
  });

  test("a unit out of the analysis does not count toward its treatment that day", () => {
    const summary = summaryOf(
      scenario({
        units: [
          {
            id: "a",
            code: "T-1",
            treatment: "t",
            events: [],
            baseline: null,
            initialCount: null,
          },
          {
            id: "b",
            code: "T-2",
            treatment: "t",
            events: [event("contaminated", grown)],
            baseline: null,
            initialCount: null,
          },
          {
            id: "c",
            code: "T-3",
            treatment: "t",
            events: [],
            baseline: null,
            initialCount: null,
          },
          {
            id: "k",
            code: "C-1",
            treatment: "c",
            events: [],
            baseline: null,
            initialCount: null,
          },
        ],
      }),
    );
    expect(summaryCell(summary, "t", sown.id)!.count?.n).toBe(3);
    // T-2 excluded; remaining rates are 5/10 and 40/40.
    expect(summaryCell(summary, "t", grown.id)!.count?.mean).toBe(22.5);
    expect(summaryCell(summary, "t", grown.id)!.rate).toEqual({
      n: 2,
      mean: 0.75,
      sd: expect.closeTo(0.3536, 3),
      se: expect.closeTo(0.25, 3),
    });
  });

  test("an unclear photograph takes its own day out, unless the experiment counts it", () => {
    const images = DISHES.map((image) =>
      image.unit === "a" && image.observation === grown.id
        ? { ...image, unclear: true }
        : image,
    );
    const out = summaryOf(scenario({ images }));
    expect(summaryCell(out, "t", sown.id)!.count?.n).toBe(3);
    expect(summaryCell(out, "t", grown.id)!.count?.n).toBe(2);
    const counted = summaryOf(
      scenario({ images, experiment: { ...experiment, countsUnclear: true } }),
    );
    expect(summaryCell(counted, "t", grown.id)!.count?.n).toBe(3);
  });

  test("a unit whose first photograph is unclear keeps its later counts and has no rate", () => {
    const images = DISHES.map((image) =>
      image.unit === "a" && image.observation === sown.id
        ? { ...image, unclear: true }
        : image,
    );
    const summary = summaryOf(scenario({ images }));
    expect(summaryCell(summary, "t", sown.id)!.count?.n).toBe(2);
    expect(summaryCell(summary, "t", grown.id)!.count?.n).toBe(3);
    expect(summaryCell(summary, "t", grown.id)!.rate?.n).toBe(2);
    expect(summary.unrated).toEqual([{ id: "a", code: "T-1", gap: "unclear" }]);
  });

  test("a unit that names another observation is rated against its count that day", () => {
    const images = DISHES.map((image) =>
      image.unit === "a" && image.observation === sown.id
        ? { ...image, unclear: true }
        : image,
    );
    const summary = summaryOf(
      scenario({
        images,
        units: [
          {
            id: "a",
            code: "T-1",
            treatment: "t",
            events: [],
            baseline: grown.id,
            initialCount: null,
          },
          {
            id: "b",
            code: "T-2",
            treatment: "t",
            events: [],
            baseline: null,
            initialCount: null,
          },
          {
            id: "c",
            code: "T-3",
            treatment: "t",
            events: [],
            baseline: null,
            initialCount: null,
          },
          {
            id: "k",
            code: "C-1",
            treatment: "c",
            events: [],
            baseline: null,
            initialCount: null,
          },
        ],
      }),
    );
    expect(summaryCell(summary, "t", grown.id)!.rate?.n).toBe(2);
    expect(summaryCell(summary, "t", grown.id)!.rate?.mean).toBe(0.875);
    expect(summaryCell(summary, "t", sown.id)!.rate).toBeNull();
  });

  test("a single unit has a mean and no spread", () => {
    const summary = summaryOf(
      scenario({
        images: [
          photograph("k", sown, { detectionTally: { ungerminated: 8 } }),
          photograph("k", grown, { detectionTally: { germinated: 6 } }),
        ],
      }),
    );
    expect(summaryCell(summary, "c", grown.id)!.rate).toEqual({
      n: 1,
      mean: 0.75,
      sd: null,
      se: null,
    });
  });

  test("a count entered by hand counts like a photograph's", () => {
    const summary = summaryOf(
      scenario({
        images: DISHES.filter((image) => image.observation !== grown.id),
        manualReadings: [
          counted("a", grown, { germinated: 10 }),
          counted("b", grown, { germinated: 10 }),
        ],
      }),
    );
    // T-1 baseline 10, T-2 baseline 20; T-3 has no reading on grown.
    expect(summaryCell(summary, "t", grown.id)!.count).toEqual({
      n: 2,
      mean: 10,
      sd: 0,
      se: 0,
    });
    expect(summaryCell(summary, "t", grown.id)!.rate?.mean).toBe(0.75);
  });

  test("a set initial count rates the first observation, each unit over its own", () => {
    const measured = scenario({
      experiment: { ...experiment, measurement: fixedCount(50) },
    });
    const summary = summaryOf({
      ...measured,
      units: measured.units.map((unit) =>
        unit.id === "a" ? { ...unit, initialCount: 25 } : unit,
      ),
    });
    expect(summary.rateKind).toBe("rate");
    expect(summary.unrated).toEqual([]);
    expect(summaryCell(summary, "t", sown.id)!.rate).toMatchObject({
      n: 3,
      mean: 0,
    });
    // 5/25, 15/50 and 40/50.
    expect(summaryCell(summary, "t", grown.id)!.rate?.mean).toBeCloseTo(
      1.3 / 3,
      10,
    );
  });

  test("a visible proportion is named as one, and needs a single observation", () => {
    const summary = summaryOf(
      scenario({
        experiment: { ...experiment, measurement: sameDay() },
        observations: [grown],
        images: DISHES.filter((image) => image.observation === grown.id),
      }),
    );
    expect(summary.rateKind).toBe("visible_proportion");
    // 5/10, 15/20 and 40/40.
    expect(summaryCell(summary, "t", grown.id)!.rate).toMatchObject({
      n: 3,
      mean: 0.75,
    });
  });

  test("a unit that counted nothing on the first day has no rate", () => {
    const summary = summaryOf(
      scenario({
        images: [
          photograph("k", sown, { detectionTally: {} }),
          photograph("k", grown, { detectionTally: { germinated: 2 } }),
        ],
      }),
    );
    expect(summaryCell(summary, "c", grown.id)!.count?.mean).toBe(2);
    expect(summaryCell(summary, "c", grown.id)!.rate).toBeNull();
  });

  test("a unit not read on the first day has no rate on any day", () => {
    const summary = summaryOf(
      scenario({
        images: [photograph("k", grown, { detectionTally: { germinated: 2 } })],
      }),
    );
    expect(summaryCell(summary, "c", grown.id)!.count?.mean).toBe(2);
    expect(summaryCell(summary, "c", grown.id)!.rate).toBeNull();
  });

  test("a mean over other units than before is marked, for each measure on its own", () => {
    // T-2 has no baseline once its first photograph is gone, so it never enters the rate.
    const summary = summaryOf(
      scenario({
        images: DISHES.filter(
          (image) =>
            !(image.unit === "b" && image.observation === sown.id) &&
            !(image.unit === "c" && image.observation === grown.id),
        ),
      }),
    );
    expect(summaryCell(summary, "t", sown.id)!.compositionChange).toEqual({
      count: null,
      rate: null,
    });
    expect(summaryCell(summary, "t", grown.id)!.compositionChange).toEqual({
      count: { previousObservation: sown.id, left: 1, joined: 1 },
      // The first day has no rate to compare with.
      rate: null,
    });
    const same = summaryOf(scenario({ images: DISHES }));
    expect(
      summaryCell(same, "t", grown.id)!.compositionChange.count,
    ).toBeNull();
  });

  test("an experiment without observations has no cells", () => {
    expect(summaryOf(scenario({ observations: [], images: [] }))).toEqual({
      rateKind: "rate",
      unrated: [],
      cells: [],
    });
  });
});
