import { describe, expect, test } from "bun:test";

import type {
  DesignObservation,
  ExperimentRecords,
  ObservationImageCell,
  Unit,
} from "../../domain/experiments/read-model";
import type { ReleaseStamp } from "../../domain/experiments/releases";
import { experimentResult } from "../../domain/experiments/result";
import type { Experiment, Treatment } from "../../domain/experiments/schema";
import {
  fixedCount,
  measuredDay,
  sameDay,
} from "../../domain/experiments/testing";
import type { Model } from "../../domain/models/schema";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import type { WorkbookCell } from "../../lib/spreadsheet/workbook";
import { formatUtcTimestamp } from "../../ui/Timestamp";
import { experimentWorkbook, experimentWorkbookFilename } from "./workbook";

const SEEDS: Model = {
  id: "seed-detector",
  name: "Seed germination",
  classes: ["ungerminated", "germinated"],
  numeratorClasses: ["germinated"],
  denominatorClasses: ["ungerminated", "germinated"],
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
  measurement: measuredDay(),
  createdAt: "2026-09-01T00:00:00.000Z",
};

const SOWN: DesignObservation = {
  id: "sown",
  ordinal: 1,
  observedOn: "2026-09-01",
  note: "",
  hasRecords: true,
  baselineDay: true,
  numeratorClasses: ["germinated"],
};

const ROOTED: DesignObservation = {
  id: "rooted",
  ordinal: 2,
  observedOn: "2026-09-15",
  note: "",
  hasRecords: true,
  baselineDay: false,
  numeratorClasses: ["germinated"],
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
  return {
    id: code,
    code,
    treatment: TREATMENT.id,
    events,
    baseline: null,
    initialCount: null,
  };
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
    detectionVersionId: null,
    framingDigest: null,
    dish: null,
    uncertainty: null,
    hasPendingAi: false,
    annotationTally: null,
    annotationRevisionId: null,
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

const RELEASE: ReleaseStamp = {
  kind: "published",
  version: 3,
  label: "Submission",
  createdAt: "2026-09-18T23:30:00.000Z",
};

describe("what the file is called", () => {
  test("is named for the experiment", () => {
    expect(experimentWorkbookFilename(EXPERIMENT, null)).toBe(
      "Germination trial.xlsx",
    );
  });

  test("tells a release's file apart", () => {
    expect(experimentWorkbookFilename(EXPERIMENT, RELEASE)).toBe(
      "Germination trial v3.xlsx",
    );
  });

  test("falls back to what the page is called", () => {
    expect(
      experimentWorkbookFilename({ ...EXPERIMENT, name: "//" }, null),
    ).toBe("Experiments.xlsx");
  });
});

function book(overrides: Partial<ExperimentRecords> = {}) {
  return experimentWorkbook(
    experimentResult(source(overrides)),
    "2026-09-20",
    null,
  ).sheets;
}
test.each(["Summary", "汇总", "Rates", "比率"])(
  "fixed sheet names when experiment is %s",
  (name) => {
    expect(
      book({ experiment: { ...EXPERIMENT, name } }).map((s) => s.name),
    ).toEqual(["Records", "Rates", "Summary"]);
  },
);
const texts = (sheet: { rows: readonly (readonly WorkbookCell[])[] }) =>
  sheet.rows.flat().flatMap((cell) => (cell.kind === "text" ? cell.text : []));

test("every sheet of a release says which one it is and when it was published", () => {
  const released = experimentWorkbook(
    experimentResult(source()),
    "2026-09-20",
    RELEASE,
  ).sheets;
  const published = formatUtcTimestamp(RELEASE.createdAt);
  expect(published).toEndWith("UTC");
  expect(released).toHaveLength(3);
  for (const sheet of released) {
    expect(texts(sheet)).toContain("v3 · Submission");
    expect(texts(sheet)).toContain(published);
  }
  // Apart from that, it is the workbook of the same records.
  const [plain] = book();
  expect(released[0]!.rows.slice(-3)).toEqual(plain!.rows.slice(-3));
  for (const sheet of book())
    expect(texts(sheet)).not.toContain("Result version");
});

test("a release the application made itself is named in the reader's language", () => {
  const [sheet] = experimentWorkbook(experimentResult(source()), "2026-09-20", {
    ...RELEASE,
    kind: "upgraded",
    label: "Pre-upgrade",
  }).sheets;
  expect(texts(sheet!)).toContain("v3 · Before the upgrade");
});

test("every sheet says what the experiment measures", () => {
  for (const [measurement, formula] of [
    [
      measuredDay(),
      "Germinated ÷ first observation (Ungerminated + Germinated)",
    ],
    [fixedCount(50), "Germinated ÷ initial count of 50"],
    [sameDay(), "Germinated ÷ visible that day (Ungerminated + Germinated)"],
  ] as const)
    for (const sheet of book({ experiment: { ...EXPERIMENT, measurement } }))
      expect(texts(sheet)).toContain(formula);
});

test("days that counted different classes are each exported under their own", () => {
  const viable = ["ungerminated", "germinated"];
  const result = experimentResult(
    source({
      images: [
        image("A1", SOWN.id, { ungerminated: 18, germinated: 2 }),
        image("A1", ROOTED.id, { ungerminated: 10, germinated: 10 }),
      ],
    }),
    new Map([
      [SOWN.id, viable],
      [ROOTED.id, ["germinated"]],
    ]),
  );
  const { sheets } = experimentWorkbook(result, "2026-09-20", RELEASE);
  for (const sheet of sheets) {
    expect(texts(sheet)).toContain(
      "Each observation by its own classes (result from before the upgrade) · that day's counted classes ÷ first observation (Ungerminated + Germinated)",
    );
    expect(texts(sheet)).not.toContain(
      "Germinated ÷ first observation (Ungerminated + Germinated)",
    );
  }
  const [records, rates, summary] = sheets;
  for (const sheet of [records!, rates!])
    // Frozen with the header, right under the days they belong to.
    expect(
      sheet.rows[sheet.stickyRows - 1]!.flatMap((cell) =>
        cell.kind === "text" ? cell.text : [],
      ),
    ).toEqual([
      "Counted classes: Ungerminated and Germinated",
      "Counted classes: Germinated",
    ]);
  const lines = summary!.rows.slice(summary!.stickyRows);
  expect(summary!.rows[summary!.stickyRows - 1]).toHaveLength(9);
  expect(
    lines
      .slice(0, 4)
      .map((row) =>
        [row[2], row[5]].map((cell) =>
          cell && "text" in cell ? cell.text : cell,
        ),
      ),
  ).toEqual([
    ["Ungerminated and Germinated", { kind: "count", count: 1 }],
    ["Ungerminated and Germinated", { kind: "count", count: 0 }],
    ["Germinated", { kind: "count", count: 1 }],
    ["Germinated", { kind: "count", count: 1 }],
  ]);
});

test("a set initial count heads its own column and rates every day", () => {
  const [, rates, summary] = book({
    experiment: { ...EXPERIMENT, measurement: fixedCount(50) },
    units: [unit("A1"), { ...unit("A2"), initialCount: 40 }],
  });
  const header = rates!.rows[rates!.stickyRows - 1]!;
  expect(header[5]).toMatchObject({ text: "Initial count" });
  expect(rates!.rows.slice(rates!.stickyRows).map((row) => row[5])).toEqual([
    { kind: "count", count: 50 },
    { kind: "count", count: 40 },
  ]);
  expect(
    rates!.rows.slice(rates!.stickyRows).map((row) => [row[6], row[8]]),
  ).toEqual([
    [
      { kind: "ratio", ratio: 0 },
      { kind: "ratio", ratio: 0.3 },
    ],
    [
      { kind: "ratio", ratio: 0 },
      { kind: "ratio", ratio: 0.25 },
    ],
  ]);
  expect(texts(summary!)).toContain("Rate");
});

test("a visible proportion is never labelled a rate", () => {
  const sheets = book({
    experiment: { ...EXPERIMENT, measurement: sameDay() },
  });
  expect(sheets.map((sheet) => sheet.name)).toEqual([
    "Records",
    "Visible proportion",
    "Summary",
  ]);
  const [, proportions, summary] = sheets;
  const header = proportions!.rows[proportions!.stickyRows - 1]!;
  expect(
    header.flatMap((cell) => (cell.kind === "text" ? cell.text : [])),
  ).not.toContain("Rate baseline");
  expect(texts(summary!)).toContain("Visible proportion");
  expect(texts(summary!)).not.toContain("Rate");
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
  expect(result.slice(2, 6)).toEqual([
    { kind: "text", text: "Day note" },
    { kind: "text", text: "Rate" },
    { kind: "count", count: 2 },
    { kind: "ratio", ratio: 0.625 },
  ]);
  expect(result[6]).toMatchObject({
    kind: "ratio",
    ratio: expect.closeTo(0.17678, 4),
  });
  expect(result[7]).toMatchObject({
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
        revisionId: "5f0c7a52-9a3e-4c1e-8f0b-0a7d3c0e9b11",
        number: 1,
        recordedBy: null,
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
      // A2: zero baseline, rated day has count -> cites the day that counted nothing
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
    text: "Unreviewed detection · Sep 1, 2026: zero baseline",
  });
  expect(dataRows[2]!.at(-1)).toEqual({ kind: "blank" });
  expect(dataRows[3]!.at(-1)).toEqual({
    kind: "text",
    text: "Contaminated: excluded from analysis at this observation · Unreviewed detection",
  });
});

test("the export follows the experiment, not its model's changeable defaults", () => {
  const later = { ...SEEDS, numeratorClasses: ["ungerminated"] };
  expect(book({ model: later })).toEqual(book());
});
