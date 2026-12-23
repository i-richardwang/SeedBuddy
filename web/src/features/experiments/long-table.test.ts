import { describe, expect, test } from "bun:test";

import type { ExperimentRecords } from "../../domain/experiments/read-model";
import {
  counted,
  event,
  observation,
  photograph,
  records,
} from "../../domain/experiments/testing";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import { experimentLongTable, experimentLongTableFilename } from "./long-table";
import { experimentWorkbook } from "./workbook";

const sown = observation(1, ["ungerminated", "germinated", "dead"]);
const later = observation(8, ["germinated"]);

const treatment = {
  id: "control",
  name: "CK, dark",
  factor: { name: "BA", level: "0.5", unit: "mg/L" },
  note: "",
  position: 1,
};

function source(overrides: Partial<ExperimentRecords> = {}): ExperimentRecords {
  const base = records();
  return {
    ...base,
    experiment: { ...base.experiment, inoculatedOn: "2026-08-31" },
    effectiveVersionId: "seeds.v3",
    treatments: [treatment],
    units: [
      {
        id: "u1",
        code: "A1",
        treatment: treatment.id,
        events: [],
        baseline: null,
      },
    ],
    observations: [sown, later],
    ...overrides,
  };
}

/** The table's rows, keyed by column. */
function table(overrides: Partial<ExperimentRecords> = {}) {
  const [header, ...rows] = experimentLongTable(source(overrides));
  return rows.map((row) =>
    Object.fromEntries(row.map((value, index) => [header![index]!, value])),
  );
}

describe("the long table", () => {
  test("has a row for every unit on every observation, and a header even without one", () => {
    expect(experimentLongTable(source({ observations: [] }))).toEqual([
      [
        "experiment_id",
        "experiment_name",
        "archived",
        "model_id",
        "effective_version_id",
        "treatment",
        "factor_name",
        "factor_level",
        "factor_unit",
        "unit_code",
        "observation_date",
        "days_after_inoculation",
        "counted_classes",
        "count",
        "baseline_count",
        "baseline_date",
        "rate",
        "reading_source",
        "excluded",
        "exclusion_reason",
        "unclear",
        ...SEED_DETECTOR.classes.map((name) => `class_${name}`),
      ],
    ]);
    const rows = table({
      images: [
        photograph("u1", sown, {
          detectionTally: { ungerminated: 18, germinated: 2 },
        }),
        photograph("u1", later, {
          state: "reviewed",
          detectionTally: { ungerminated: 6, germinated: 14 },
          annotationTally: { ungerminated: 4, germinated: 15, empty: 1 },
        }),
      ],
    });
    expect(rows).toEqual([
      {
        experiment_id: "experiment",
        experiment_name: "Experiment",
        archived: false,
        model_id: "seed-detector",
        effective_version_id: "seeds.v3",
        treatment: "CK, dark",
        factor_name: "BA",
        factor_level: "0.5",
        factor_unit: "mg/L",
        unit_code: "A1",
        observation_date: "2026-09-01",
        days_after_inoculation: 1,
        counted_classes: "ungerminated;germinated;dead",
        count: 20,
        baseline_count: 20,
        baseline_date: "2026-09-01",
        rate: null,
        reading_source: "detection",
        excluded: false,
        exclusion_reason: null,
        unclear: false,
        class_ungerminated: 18,
        class_germinated: 2,
        class_empty: 0,
        class_dead: 0,
      },
      expect.objectContaining({
        days_after_inoculation: 8,
        counted_classes: "germinated",
        count: 15,
        rate: 0.75,
        reading_source: "review",
        class_ungerminated: 4,
        class_germinated: 15,
        class_empty: 1,
        class_dead: 0,
      }),
    ]);
  });

  test("leaves a class nobody looked for missing instead of zero", () => {
    const [first, second] = table({
      images: [
        photograph("u1", sown, {
          detectionTally: { ungerminated: 18 },
          detectionClasses: ["ungerminated"],
        }),
        photograph("u1", later, { detectionTally: { germinated: 9 } }),
      ],
      manualReadings: [counted("u1", later, { germinated: 11 })],
    });
    expect(first).toMatchObject({
      count: null,
      reading_source: null,
      class_ungerminated: 18,
      class_germinated: null,
    });
    expect(second).toMatchObject({
      count: 11,
      reading_source: "manual",
      class_ungerminated: null,
      class_germinated: 11,
    });
  });

  test("an excluded row keeps its counts and says why it is out", () => {
    const [first, second] = table({
      units: [
        {
          id: "u1",
          code: "A1",
          treatment: treatment.id,
          events: [event("contaminated", later)],
          baseline: null,
        },
      ],
      images: [
        photograph("u1", sown, {
          detectionTally: { ungerminated: 20 },
          unclear: true,
        }),
        photograph("u1", later, { detectionTally: { germinated: 9 } }),
      ],
    });
    expect(first).toMatchObject({
      count: 20,
      excluded: true,
      exclusion_reason: "unclear",
      unclear: true,
    });
    expect(second).toMatchObject({
      count: 9,
      rate: null,
      excluded: true,
      exclusion_reason: "contaminated",
      unclear: false,
      class_germinated: 9,
    });
  });

  test("agrees with the workbook on every count and rate", () => {
    const shared = source({
      images: [
        photograph("u1", sown, { detectionTally: { ungerminated: 20 } }),
        photograph("u1", later, { detectionTally: { germinated: 7 } }),
      ],
    });
    const [counts, rates] = experimentWorkbook(shared, "2026-09-20").sheets;
    const [header, ...rows] = experimentLongTable(shared);
    const column = (name: string) =>
      rows.map((row) => row[header!.indexOf(name)]);
    const cells = counts!.rows.at(-1)!;
    expect([cells.at(-4), cells.at(-2)]).toEqual(
      column("count").map((count) => ({
        kind: "count",
        count: count as number,
      })),
    );
    expect(rates!.rows.at(-1)!.at(-2)).toEqual({
      kind: "ratio",
      ratio: column("rate")[1] as number,
    });
  });
});

test("the file is named for the experiment", () => {
  const { experiment } = source();
  expect(experimentLongTableFilename({ ...experiment, name: "BA/光照" })).toBe(
    "BA 光照.csv",
  );
});
