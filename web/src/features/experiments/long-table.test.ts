import { describe, expect, test } from "bun:test";

import type { ExperimentRecords } from "../../domain/experiments/read-model";
import type { ReleaseStamp } from "../../domain/experiments/releases";
import { experimentResult } from "../../domain/experiments/result";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
  sameDay,
} from "../../domain/experiments/testing";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import { experimentLongTable, experimentLongTableFilename } from "./long-table";
import { experimentWorkbook } from "./workbook";

const sown = observation(1);
const later = observation(8);
const measurement = measuredDay(
  ["germinated"],
  ["ungerminated", "germinated", "dead"],
);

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
    experiment: {
      ...base.experiment,
      inoculatedOn: "2026-08-31",
      measurement,
    },
    effectiveVersionId: "seeds.v3",
    treatments: [treatment],
    units: [
      {
        id: "u1",
        code: "A1",
        treatment: treatment.id,
        events: [],
        baseline: null,
        initialCount: null,
      },
    ],
    observations: [sown, later],
    ...overrides,
  };
}

function longTable(
  overrides: Partial<ExperimentRecords> = {},
  release: ReleaseStamp | null = null,
) {
  return experimentLongTable(experimentResult(source(overrides)), release);
}

/** The table's rows, keyed by column. */
function table(overrides: Partial<ExperimentRecords> = {}) {
  const [header, ...rows] = longTable(overrides);
  return rows.map((row) =>
    Object.fromEntries(row.map((value, index) => [header![index]!, value])),
  );
}

// Scripts read the export by these names, so a name that is here stays.
const COLUMNS = [
  "experiment_id",
  "experiment_name",
  "plant_material",
  "explant_type",
  "base_medium",
  "experiment_note",
  "inoculated_on",
  "model_id",
  "effective_version_id",
  "baseline_mode",
  "rate_kind",
  "denominator_classes",
  "default_initial_count",
  "counts_unclear",
  "treatment_id",
  "treatment",
  "factor_name",
  "factor_level",
  "factor_unit",
  "treatment_note",
  "unit_id",
  "unit_code",
  "observation_id",
  "observation_date",
  "observation_note",
  "days_after_inoculation",
  "numerator_classes",
  "numerator_count",
  "denominator_count",
  "rate",
  "reading_source",
  "denominator_source",
  "baseline_observation_id",
  "baseline_date",
  "excluded",
  "exclusion_reason",
  "unclear",
  "culture_events",
  "image_digest",
  "annotation_revision_id",
  "manual_revision_id",
  "detection_version_id",
  "framing_digest",
  "dish_x",
  "dish_y",
  "dish_radius",
  ...SEED_DETECTOR.classes.map((name) => `class_${name}`),
  "archived",
  "release_version",
  "release_label",
  "released_at",
];

describe("the long table", () => {
  test("has a row for every unit on every observation, and a header even without one", () => {
    expect(longTable({ observations: [] })).toEqual([COLUMNS]);
    const rows = table({
      images: [
        photograph("u1", sown, {
          detectionTally: { ungerminated: 18, germinated: 2 },
          detectionVersionId: "seeds.v3",
          framingDigest: "circle",
          dish: { x: 300, y: 310.5, radius: 250 },
        }),
        photograph("u1", later, {
          state: "reviewed",
          detectionVersionId: "seeds.v3",
          annotationRevisionId: "revision",
          detectionTally: { ungerminated: 6, germinated: 14 },
          annotationTally: { ungerminated: 4, germinated: 15, empty: 1 },
        }),
      ],
    });
    expect(rows).toEqual([
      {
        experiment_id: "experiment",
        experiment_name: "Experiment",
        plant_material: "",
        explant_type: "",
        base_medium: "",
        experiment_note: "",
        inoculated_on: "2026-08-31",
        model_id: "seed-detector",
        effective_version_id: "seeds.v3",
        baseline_mode: "measured_day",
        rate_kind: "rate",
        denominator_classes: "ungerminated;germinated;dead",
        default_initial_count: null,
        counts_unclear: false,
        treatment_id: "control",
        treatment: "CK, dark",
        factor_name: "BA",
        factor_level: "0.5",
        factor_unit: "mg/L",
        treatment_note: "",
        unit_id: "u1",
        unit_code: "A1",
        observation_id: "day-1",
        observation_date: "2026-09-01",
        observation_note: "",
        days_after_inoculation: 1,
        numerator_classes: "germinated",
        numerator_count: 2,
        denominator_count: null,
        rate: null,
        reading_source: "detection",
        denominator_source: null,
        baseline_observation_id: null,
        baseline_date: null,
        excluded: false,
        exclusion_reason: null,
        unclear: false,
        culture_events: null,
        image_digest: "a".repeat(64),
        annotation_revision_id: null,
        manual_revision_id: null,
        detection_version_id: "seeds.v3",
        framing_digest: "circle",
        dish_x: 300,
        dish_y: 310.5,
        dish_radius: 250,
        class_ungerminated: 18,
        class_germinated: 2,
        class_empty: 0,
        class_dead: 0,
        archived: false,
        release_version: null,
        release_label: null,
        released_at: null,
      },
      expect.objectContaining({
        days_after_inoculation: 8,
        numerator_classes: "germinated",
        numerator_count: 15,
        denominator_count: 20,
        baseline_date: "2026-09-01",
        rate: 0.75,
        denominator_source: "detection",
        reading_source: "review",
        annotation_revision_id: "revision",
        // A confirmed annotation leaves no detection in play.
        detection_version_id: null,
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
      numerator_count: null,
      reading_source: null,
      class_ungerminated: 18,
      class_germinated: null,
    });
    expect(second).toMatchObject({
      numerator_count: 11,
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
          initialCount: null,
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
      numerator_count: 0,
      excluded: true,
      exclusion_reason: "unclear",
      unclear: true,
    });
    expect(second).toMatchObject({
      numerator_count: 9,
      rate: null,
      excluded: true,
      exclusion_reason: "contaminated",
      unclear: false,
      class_germinated: 9,
    });
  });

  test("a rate is always the row's own numerator over its denominator", () => {
    const images = [
      photograph("u1", sown, {
        detectionTally: { ungerminated: 18, germinated: 2 },
      }),
      photograph("u1", later, {
        detectionTally: { ungerminated: 4, germinated: 12 },
      }),
    ];
    const { experiment } = source();
    const rows = (measurement: typeof experiment.measurement) =>
      table({ experiment: { ...experiment, measurement }, images }).map(
        ({
          rate_kind,
          denominator_classes,
          numerator_count,
          denominator_count,
          denominator_source,
          baseline_date,
          rate,
        }) => [
          rate_kind,
          denominator_classes,
          numerator_count,
          denominator_count,
          denominator_source,
          baseline_date,
          rate,
        ],
      );
    expect(rows(fixedCount(50))).toEqual([
      ["rate", null, 2, 50, "fixed", null, 0.04],
      ["rate", null, 12, 50, "fixed", null, 0.24],
    ]);
    const visible = "ungerminated;germinated";
    expect(rows(sameDay())).toEqual([
      ["visible_proportion", visible, 2, 20, "detection", "2026-09-01", 0.1],
      ["visible_proportion", visible, 12, 16, "detection", "2026-09-08", 0.75],
    ]);
  });

  test("agrees with the workbook on every count and rate", () => {
    const shared = experimentResult(
      source({
        images: [
          photograph("u1", sown, { detectionTally: { ungerminated: 20 } }),
          photograph("u1", later, { detectionTally: { germinated: 7 } }),
        ],
      }),
    );
    const [counts, rates] = experimentWorkbook(
      shared,
      "2026-09-20",
      null,
    ).sheets;
    const [header, ...rows] = experimentLongTable(shared, null);
    const column = (name: string) =>
      rows.map((row) => row[header!.indexOf(name)]);
    const cells = counts!.rows.at(-1)!;
    expect([cells.at(-4), cells.at(-2)]).toEqual(
      column("numerator_count").map((count) => ({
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

test("a release's table names the release on every row, over the same columns", () => {
  const release: ReleaseStamp = {
    kind: "published",
    version: 2,
    label: "Submission",
    createdAt: "2026-09-20T08:30:00.000Z",
  };
  const [header, ...rows] = longTable({}, release);
  expect(header).toEqual(longTable()[0]!);
  const at = header!.indexOf("release_version");
  expect(rows).toHaveLength(2);
  for (const row of rows)
    expect(row.slice(at, at + 3)).toEqual([
      release.version,
      release.label,
      release.createdAt,
    ]);
  expect(experimentLongTableFilename(source().experiment, release)).toBe(
    "Experiment v2.csv",
  );
});

test("the file is named for the experiment", () => {
  const { experiment } = source();
  expect(
    experimentLongTableFilename({ ...experiment, name: "BA/光照" }, null),
  ).toBe("BA 光照.csv");
});
