import { describe, expect, test } from "bun:test";

import type {
  ExperimentRecords,
  ObservationImageCell,
  Unit,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import type { Model } from "../../domain/models/schema";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import { experimentWorkbook, experimentWorkbookFilename } from "./workbook";

const SEEDS: Model = {
  id: "seed-detector",
  name: "Seed germination",
  classes: ["ungerminated", "germinated"],
  countedClasses: ["ungerminated", "germinated"],
  area: "image",
  annotation: DEFAULT_MODEL_ANNOTATION,
};

const EXPERIMENT: Experiment = {
  id: "experiment",
  name: "Germination trial",
  modelId: "seed-detector",
  pinnedVersionId: null,
  archivedAt: null,
  plantMaterial: "Chrysanthemum 'Jinba'",
  explantType: "",
  baseMedium: "MS",
  notes: "",
  inoculatedOn: "2026-09-01",
  countsUnclear: false,
  createdAt: "2026-09-01T00:00:00.000Z",
};

const SOWN: ExperimentObservation = {
  id: "sown",
  ordinal: 1,
  observedOn: "2026-09-01",
  note: "",
  countedClasses: SEEDS.classes,
  hasRecords: true,
};

const ROOTED: ExperimentObservation = {
  id: "rooted",
  ordinal: 2,
  observedOn: "2026-09-15",
  note: "",
  countedClasses: ["germinated"],
  hasRecords: true,
};

const TREATMENT: Treatment = {
  id: "control",
  name: "CK",
  factor: { name: "BA", level: "0", unit: "mg/L" },
  note: "",
  position: 1,
};

const CONTAMINATED: Unit["events"] = [
  {
    id: "event",
    type: "contaminated",
    observation: ROOTED.id,
    recordedAt: "2026-09-15T00:00:00.000Z",
  },
];

function unit(code: string, events: Unit["events"] = []): Unit {
  return { id: code, code, treatment: TREATMENT.id, events, baseline: null };
}

function image(
  unitId: string,
  observation: string,
  tally: Record<string, number>,
  unclear = false,
): ObservationImageCell {
  return {
    id: `${unitId}-${observation}`,
    unit: unitId,
    observation,
    digest: "a".repeat(64),
    filename: `${unitId}.JPG`,
    state: "analyzed",
    detectionTally: tally,
    detectionClasses: SEEDS.classes,
    uncertainty: null,
    hasPendingAi: false,
    annotationTally: null,
    error: null,
    unclear,
  };
}

function source(overrides: Partial<ExperimentRecords> = {}): ExperimentRecords {
  return {
    experiment: EXPERIMENT,
    treatments: [TREATMENT],
    units: [unit("A1"), unit("A2")],
    observations: [SOWN, ROOTED],
    images: [
      image("A1", SOWN.id, { ungerminated: 20 }),
      image("A2", SOWN.id, { ungerminated: 20 }),
      image("A1", ROOTED.id, { germinated: 15 }),
      image("A2", ROOTED.id, { germinated: 10 }),
    ],
    manualReadings: [],
    model: SEEDS,
    defaultVersionId: null,
    effectiveVersionId: null,
    ...overrides,
  };
}

describe("what the file is called", () => {
  test("is named for the experiment", () => {
    expect(experimentWorkbookFilename(EXPERIMENT)).toBe(
      "Germination trial.xlsx",
    );
  });

  test("falls back to what the page is called", () => {
    expect(experimentWorkbookFilename({ ...EXPERIMENT, name: "//" })).toBe(
      "Experiments.xlsx",
    );
  });
});

function book(overrides: Partial<ExperimentRecords> = {}) {
  return experimentWorkbook(source(overrides), "2026-09-20").sheets;
}
test.each(["Summary", "汇总", "Rates", "比率"])(
  "fixed sheet names when experiment is %s",
  (name) => {
    expect(
      book({ experiment: { ...EXPERIMENT, name } }).map((s) => s.name),
    ).toEqual(["Records", "Rates", "Summary"]);
  },
);
test("the rate note names the first observation by ordinal regardless of export order", () => {
  const [, , summary] = book({ observations: [ROOTED, SOWN] });
  const note = summary!.rows
    .flat()
    .find(
      (cell) => cell.kind === "text" && cell.text.includes("first observation"),
    );
  expect(note).toMatchObject({
    text: expect.stringContaining("first observation (Sep 1, 2026)"),
  });
});

test("records include design, per-day metadata, and typed values with their sources", () => {
  const [records, rates, summary] = book({
    experiment: {
      ...EXPERIMENT,
      notes: "Trial note",
      archivedAt: "2026-10-01T12:00:00.000Z",
    },
    treatments: [{ ...TREATMENT, note: "Group note" }],
    observations: [SOWN, { ...ROOTED, note: "Day note" }],
  });
  expect(records!.rows.flat()).toContainEqual({
    kind: "text",
    text: "Trial note",
  });
  expect(records!.rows.flat()).toContainEqual({
    kind: "text",
    text: "Archived (Oct 1, 2026)",
  });
  const row = records!.rows[records!.stickyRows]!;
  expect(row[2]).toEqual({ kind: "text", text: "Group note" });
  expect(row.slice(-2)).toEqual([
    { kind: "count", count: 15 },
    { kind: "text", text: "Unreviewed detection" },
  ]);
  expect(rates!.rows[rates!.stickyRows]!.at(-2)).toEqual({
    kind: "ratio",
    ratio: 0.75,
  });
  const result = summary!.rows[summary!.stickyRows + 3]!;
  expect(result.slice(2, 7)).toEqual([
    { kind: "text", text: "Germinated" },
    { kind: "text", text: "Day note" },
    { kind: "text", text: "Rate" },
    { kind: "count", count: 2 },
    { kind: "ratio", ratio: 0.625 },
  ]);
  expect(result[7]).toMatchObject({
    kind: "ratio",
    ratio: expect.closeTo(0.17678, 4),
  });
  expect(result[8]).toMatchObject({
    kind: "ratio",
    ratio: expect.closeTo(0.125, 4),
  });
});
test("missing counted classes export a blank value and a visible warning with a cell note", () => {
  const [records, rates, summary] = book({
    images: [
      {
        ...image("A1", SOWN.id, { ungerminated: 5 }),
        detectionClasses: ["ungerminated"],
      },
      image("A1", ROOTED.id, { germinated: 8 }),
    ],
  });
  expect(records!.rows[records!.stickyRows]!.slice(7, 9)).toEqual([
    { kind: "blank" },
    {
      kind: "text",
      text: expect.stringContaining("⚠"),
      note: expect.stringContaining("Germinated"),
    },
  ]);
  expect(rates!.rows[rates!.stickyRows]!.at(-2)).toEqual({ kind: "blank" });
  expect(summary!.rows.at(-1)).toContainEqual({ kind: "text", text: "A1" });
});
test("including unclear, excluded empty days, manual overrides, custom baselines and rates above 100%", () => {
  const images = [
    image("A1", SOWN.id, { ungerminated: 2 }, true),
    image("A1", ROOTED.id, { germinated: 6 }),
  ];
  const [records, rates] = book({
    images,
    experiment: { ...EXPERIMENT, countsUnclear: true },
    units: [
      unit("A1", [{ ...CONTAMINATED[0]!, type: "nonviable" }]),
      { ...unit("A2", CONTAMINATED), baseline: ROOTED.id },
    ],
    manualReadings: [
      {
        unit: "A1",
        observation: ROOTED.id,
        tally: { germinated: 3 },
        recordedAt: EXPERIMENT.createdAt,
      },
    ],
  });
  expect(records!.rows[records!.stickyRows]!).toContainEqual({
    kind: "text",
    text: "Entered by hand",
  });
  expect(records!.rows[records!.stickyRows]![4]).toMatchObject({
    kind: "text",
    text: expect.stringMatching(/nonviable/i),
  });
  expect(rates!.rows[rates!.stickyRows]!.slice(-2)).toEqual([
    { kind: "ratio", ratio: 1.5 },
    { kind: "text", text: expect.stringContaining("100%") },
  ]);
  expect(records!.rows.at(-1)![5]).toMatchObject({ kind: "date" });
  expect(records!.rows.at(-1)!.at(-1)).toMatchObject({
    kind: "text",
    text: expect.stringMatching(/contaminated/i),
  });
  expect(book({ images })[0]!.rows.flat()).toContainEqual({
    kind: "text",
    text: expect.stringMatching(/unclear/i),
  });
});

test("rates status cites the baseline day for non-zero gaps and omits gap notes on empty or excluded cells", () => {
  const [, rates] = book({
    units: [unit("A1"), unit("A2"), unit("A3"), unit("A4", CONTAMINATED)],
    images: [
      // A1: unread baseline, rated day has count -> cites baseline day ("Sep 1, 2026: no count")
      image("A1", ROOTED.id, { germinated: 5 }),
      // A2: zero baseline, rated day has count -> self-contained zero-baseline message
      image("A2", SOWN.id, { ungerminated: 0 }),
      image("A2", ROOTED.id, { germinated: 2 }),
      // A3: unclear baseline, empty later day -> no misleading baseline gap on empty cell
      image("A3", SOWN.id, { ungerminated: 10 }, true),
      // A4: unread baseline, excluded later day -> only exclusion note, no baseline gap
      image("A4", ROOTED.id, { germinated: 4 }),
    ],
  });
  const dataRows = rates!.rows.slice(rates!.stickyRows);
  expect(dataRows[0]!.at(-1)).toEqual({
    kind: "text",
    text: "Unreviewed detection · Sep 1, 2026: no count",
  });
  expect(dataRows[1]!.at(-1)).toEqual({
    kind: "text",
    text: "Unreviewed detection · Zero baseline · rate undefined",
  });
  expect(dataRows[2]!.at(-1)).toEqual({ kind: "blank" });
  expect(dataRows[3]!.at(-1)).toEqual({
    kind: "text",
    text: "Contaminated: excluded from analysis at this observation · Unreviewed detection",
  });
});

test("an archived experiment names each day's classes, not the model's changeable default", () => {
  const archived = { ...EXPERIMENT, archivedAt: "2026-10-01T12:00:00.000Z" };
  const labels = (overrides: Partial<ExperimentRecords>) =>
    book(overrides).map(({ rows }) =>
      rows.some((row) =>
        row.some((cell) => cell.kind === "text" && cell.text === DEFAULTS),
      ),
    );
  const DEFAULTS = "Counted by default";
  expect(labels({})).toEqual([true, true, true]);
  expect(labels({ experiment: archived })).toEqual([false, false, false]);

  const later = { ...SEEDS, countedClasses: ["germinated"] };
  expect(book({ experiment: archived, model: later })).toEqual(
    book({ experiment: archived }),
  );
});
