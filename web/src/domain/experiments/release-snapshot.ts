import { z } from "zod";

import { countsAlike } from "./cell-reading";
import type { CompositionChange, DesignObservation } from "./read-model";
import type { ExperimentResult } from "./result";

/*
 * The stored form of a release. Releases are kept for good, so this file names every field itself and
 * borrows no schema from the rest of the application: a change there cannot change what is already
 * stored. When a result comes to say more, `readReleaseSnapshot` stops compiling. Then add a version 2
 * beside this one and have the reader fill in what version 1 never said. Never edit version 1.
 */

const uuid = z.uuid();
const instant = z.iso.datetime({ offset: true });
const day = z.iso.date();
const count = z.int().min(0);
const classes = z.array(z.string());
const tally = z.record(z.string(), count);
const source = z.enum(["review", "detection", "manual"]);
const gap = z.enum(["unread", "unclear", "event", "zero"]);

const measurement = z.discriminatedUnion("baselineMode", [
  z.strictObject({
    baselineMode: z.literal("measured_day"),
    numeratorClasses: classes,
    denominatorClasses: classes,
  }),
  z.strictObject({
    baselineMode: z.literal("fixed_count"),
    numeratorClasses: classes,
    defaultInitialCount: count,
  }),
  z.strictObject({
    baselineMode: z.literal("same_day"),
    numeratorClasses: classes,
    denominatorClasses: classes,
  }),
]);

const design = z.strictObject({
  experiment: z.strictObject({
    id: uuid,
    name: z.string(),
    modelId: z.string(),
    pinnedVersionId: z.string().nullable(),
    archivedAt: instant.nullable(),
    plantMaterial: z.string(),
    explantType: z.string(),
    baseMedium: z.string(),
    notes: z.string(),
    inoculatedOn: day,
    countsUnclear: z.boolean(),
    measurement,
    createdAt: instant,
  }),
  model: z.strictObject({ id: z.string(), name: z.string(), classes }),
  effectiveVersionId: z.string().nullable(),
  treatments: z.array(
    z.strictObject({
      id: uuid,
      name: z.string(),
      factor: z
        .strictObject({ name: z.string(), level: z.string(), unit: z.string() })
        .nullable(),
      note: z.string(),
      position: z.int(),
    }),
  ),
  observations: z.array(
    z.strictObject({
      id: uuid,
      ordinal: z.int(),
      observedOn: day,
      note: z.string(),
      hasRecords: z.boolean(),
      baselineDay: z.boolean(),
      numeratorClasses: classes,
    }),
  ),
});

const cultureEvent = z.strictObject({
  id: uuid,
  type: z.enum([
    "contaminated",
    "nonviable",
    "discarded",
    "harvested",
    "missing",
  ]),
  observation: uuid,
  recordedAt: instant,
});

const denominator = z.strictObject({
  observation: uuid.nullable(),
  count: count.nullable(),
  source: z.enum([...source.options, "fixed"]).nullable(),
  gap: gap.nullable(),
});

const cell = z.strictObject({
  observation: uuid,
  reading: z.strictObject({ count, source }).nullable(),
  unfoundClasses: classes,
  exclusion: z
    .discriminatedUnion("reason", [
      z.strictObject({ reason: z.literal("event"), event: cultureEvent }),
      z.strictObject({ reason: z.literal("unclear") }),
    ])
    .nullable(),
  denominator: denominator.nullable(),
  rate: z.number().nullable(),
  countDrop: z
    .strictObject({ previousCount: count, previousObservation: uuid })
    .nullable(),
  image: z
    .strictObject({
      id: uuid,
      digest: z.string(),
      filename: z.string(),
      state: z.enum(["unread", "pending", "failed", "analyzed", "reviewed"]),
      detectionTally: tally.nullable(),
      detectionClasses: classes,
      detectionVersionId: z.string().nullable(),
      framingDigest: z.string().nullable(),
      uncertainty: z
        .strictObject({
          boxes: count,
          lowConfidenceCount: count,
          minScore: z.number(),
        })
        .nullable(),
      hasPendingAi: z.boolean(),
      annotationTally: tally.nullable(),
      annotationRevisionId: uuid.nullable(),
      error: z.string().nullable(),
      unclear: z.boolean(),
      dish: z
        .strictObject({ x: z.number(), y: z.number(), radius: z.number() })
        .nullable(),
    })
    .nullable(),
  manual: z
    .strictObject({
      tally,
      revisionId: uuid,
      number: z.int(),
      recordedAt: instant,
      recordedBy: z.string().nullable(),
    })
    .nullable(),
});

const row = z.strictObject({
  unit: z.strictObject({
    id: uuid,
    code: z.string(),
    treatment: uuid,
    events: z.array(cultureEvent),
    baseline: uuid.nullable(),
    initialCount: count.nullable(),
  }),
  cells: z.array(cell),
  baseline: denominator
    .extend({ named: z.boolean(), wanted: z.boolean() })
    .nullable(),
});

const statistic = z
  .strictObject({
    n: z.int(),
    mean: z.number(),
    sd: z.number().nullable(),
    se: z.number().nullable(),
  })
  .nullable();

const compositionChange = z
  .strictObject({ previousObservation: uuid, left: count, joined: count })
  .nullable();

const summary = z.strictObject({
  rateKind: z.enum(["rate", "visible_proportion"]),
  unrated: z.array(z.strictObject({ id: uuid, code: z.string(), gap })),
  cells: z.array(
    z.strictObject({
      treatment: uuid,
      observation: uuid,
      count: statistic,
      rate: statistic,
      compositionChange: z.strictObject({
        count: compositionChange,
        rate: compositionChange,
      }),
    }),
  ),
});

export const releaseSnapshotV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  design,
  rows: z.array(row),
  summary,
});

/** Every version ever stored. */
export type ReleaseSnapshot = z.infer<typeof releaseSnapshotV1Schema>;

/** Refuses a result that says anything version 1 has no place for. */
export function toReleaseSnapshot(result: ExperimentResult): ReleaseSnapshot {
  return releaseSnapshotV1Schema.parse({ schemaVersion: 1, ...result });
}

function comparableCompositionChange(
  change: CompositionChange | null,
  observation: DesignObservation | undefined,
  observations: ReadonlyMap<string, DesignObservation>,
): CompositionChange | null {
  if (!change || !observation) return change;
  const previous = observations.get(change.previousObservation);
  return previous && countsAlike(previous, observation) ? change : null;
}

export function readReleaseSnapshot(stored: unknown): ExperimentResult {
  const { schemaVersion: _, ...result } = releaseSnapshotV1Schema.parse(stored);
  const observations = new Map(
    result.design.observations.map((day) => [day.id, day]),
  );
  return {
    ...result,
    summary: {
      ...result.summary,
      cells: result.summary.cells.map((cell) => {
        const observation = observations.get(cell.observation);
        return {
          ...cell,
          compositionChange: {
            count: comparableCompositionChange(
              cell.compositionChange.count,
              observation,
              observations,
            ),
            rate: comparableCompositionChange(
              cell.compositionChange.rate,
              observation,
              observations,
            ),
          },
        };
      }),
    },
  };
}
