import { expect, test } from "bun:test";

import { releaseRequestSchema, releaseSnapshotSchema } from "./releases";
import { recordsSummary, summaryCell } from "./summary";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [EXPERIMENT, TREATMENT, SOWN, GROWN, REVISION] = [1, 2, 3, 4, 5].map(
  uuid,
) as [string, string, string, string, string];
const [A1, A2, A3] = [11, 12, 13].map(uuid) as [string, string, string];
const CLASSES = ["ungerminated", "germinated", "empty", "dead"];

const photograph = (n: number, unit: string, observation: string) => ({
  id: uuid(n),
  unit,
  observation,
  digest: String(n % 10).repeat(64),
  filename: `IMG_${n}.jpg`,
  state: "analyzed",
  detectionTally: { ungerminated: 40, germinated: 10 },
  detectionClasses: CLASSES,
  uncertainty: { boxes: 50, lowConfidenceCount: 6, minScore: 0.31 },
  hasPendingAi: false,
  annotationTally: null,
  annotationRevisionId: null,
  error: null,
  unclear: false,
});

/**
 * A release as version 1 wrote it. Releases are never rewritten, so this must go on reading, and to
 * the same numbers, for as long as the product does. A failure here is fixed by a new schema version
 * and a reader for this one, not by editing what is stored.
 */
const VERSION_1 = {
  schemaVersion: 1,
  records: {
    experiment: {
      modelId: "seed-detector",
      pinnedVersionId: "seeds.v3",
      archivedAt: "2026-10-01T08:00:00.000Z",
      id: EXPERIMENT,
      name: "Germination",
      plantMaterial: "Arabidopsis Col-0",
      explantType: "Seeds",
      baseMedium: "MS",
      notes: "",
      inoculatedOn: "2026-09-01",
      countsUnclear: false,
      measurement: {
        baselineMode: "measured_day",
        numeratorClasses: ["germinated"],
        denominatorClasses: ["ungerminated", "germinated", "dead"],
      },
      createdAt: "2026-09-01T08:00:00.000Z",
    },
    model: {
      id: "seed-detector",
      name: "Seed germination",
      classes: CLASSES,
      numeratorClasses: ["germinated"],
      denominatorClasses: ["ungerminated", "germinated", "dead"],
      area: "dish",
      annotation: {
        coreSize: 512,
        halo: 32,
        displayScale: 1,
        instructions: "Box every seed.",
      },
    },
    defaultVersionId: "seeds.v4",
    effectiveVersionId: "seeds.v3",
    treatments: [
      {
        id: TREATMENT,
        name: "GA",
        factor: { name: "GA₃", level: "1.0", unit: "mg/L" },
        note: "",
        position: 1,
      },
    ],
    observations: [
      {
        id: SOWN,
        ordinal: 1,
        observedOn: "2026-09-01",
        note: "",
        hasRecords: true,
        baselineDay: true,
      },
      {
        id: GROWN,
        ordinal: 2,
        observedOn: "2026-09-08",
        note: "",
        hasRecords: true,
        baselineDay: false,
      },
    ],
    units: [
      {
        id: A1,
        code: "A-1",
        treatment: TREATMENT,
        events: [],
        baseline: null,
        initialCount: null,
      },
      {
        id: A2,
        code: "A-2",
        treatment: TREATMENT,
        events: [],
        baseline: SOWN,
        initialCount: 50,
      },
      {
        id: A3,
        code: "A-3",
        treatment: TREATMENT,
        events: [
          {
            id: uuid(6),
            type: "contaminated",
            observation: GROWN,
            recordedAt: "2026-09-08T09:00:00.000Z",
          },
        ],
        baseline: null,
        initialCount: null,
      },
    ],
    images: [
      photograph(21, A1, SOWN),
      photograph(22, A2, SOWN),
      photograph(23, A3, SOWN),
      {
        ...photograph(24, A1, GROWN),
        state: "reviewed",
        uncertainty: null,
        annotationTally: { ungerminated: 10, germinated: 40 },
        annotationRevisionId: REVISION,
      },
      {
        ...photograph(25, A2, GROWN),
        state: "failed",
        detectionTally: null,
        uncertainty: null,
        error: "Unreadable",
        unclear: true,
      },
      photograph(26, A3, GROWN),
    ],
    manualReadings: [
      {
        unit: A2,
        observation: GROWN,
        tally: { ungerminated: 20, germinated: 30 },
        recordedAt: "2026-09-08T10:00:00.000Z",
        revisionId: uuid(7),
      },
    ],
  },
};

test("a version 1 release still reads, and to the numbers it was published with", () => {
  const stored: unknown = JSON.parse(JSON.stringify(VERSION_1));
  const { records } = releaseSnapshotSchema.parse(stored);
  expect(releaseSnapshotSchema.parse(stored) as unknown).toEqual(stored);
  const summary = recordsSummary(records);
  expect(summaryCell(summary, TREATMENT, SOWN)).toMatchObject({
    count: { n: 3, mean: 10 },
    rate: null,
  });
  const grown = summaryCell(summary, TREATMENT, GROWN)!;
  // 40 of 50 reviewed and 30 of 50 by hand. The third unit is contaminated.
  expect(grown.count).toMatchObject({ n: 2, mean: 35 });
  expect(grown.rate!.n).toBe(2);
  expect(grown.rate!.mean).toBeCloseTo(0.7);
  expect(grown.rate!.sd).toBeCloseTo(Math.SQRT2 / 10);
});

test("a stored release of another shape is refused rather than guessed at", () => {
  for (const stored of [
    { ...VERSION_1, schemaVersion: 2 },
    { ...VERSION_1, records: { ...VERSION_1.records, extra: true } },
    { ...VERSION_1, records: { ...VERSION_1.records, units: undefined } },
  ])
    expect(releaseSnapshotSchema.safeParse(stored).success).toBe(false);
});

test("a release needs a label of its own, up to 120 characters", () => {
  const parse = (label: string) =>
    releaseRequestSchema.safeParse({ experiment: EXPERIMENT, label });
  expect(parse("  Submission  ").data).toEqual({
    experiment: EXPERIMENT,
    label: "Submission",
    note: "",
  });
  expect(parse("x".repeat(120)).success).toBe(true);
  for (const label of ["", "   ", "x".repeat(121)])
    expect(parse(label).success, JSON.stringify(label)).toBe(false);
});
