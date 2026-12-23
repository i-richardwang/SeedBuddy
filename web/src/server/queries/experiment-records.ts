import { and, count, eq, isNull, not, type SQL, sql } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";

import type { DetectionUncertainty } from "../../domain/detection/uncertainty";
import type {
  ExperimentDesign,
  ExperimentProgress,
  ExperimentRecords,
  ObservationImageCell,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ImageAnalysisState,
} from "../../domain/experiments/schema";
import type { Tally } from "../../domain/models/classes";
import {
  atArchivedPin,
  listManualReadings,
  listUnits,
  type RecordScope,
  recordsIn,
  scopeOfRead,
  type UnitScope,
  type UnitWindow,
} from "../experiments/public";
import {
  effectiveExperimentVersion,
  hasFreshOutcome,
  taskHasFailed,
  versionCanInfer,
} from "../inference/public";
import type { Executor } from "../infra/db/client";
import {
  annotationRevisions,
  experimentArchivedImagePins,
  experimentObservationImages,
  experiments,
  images,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";
import {
  detectionUncertainty,
  hasConfirmedAnnotation,
  imageDetection,
  imageReadings,
} from "../readings/public";

function dayReadings() {
  return {
    model: imageReadings({
      imageId: experimentObservationImages.imageId,
      modelId: experiments.modelId,
    }),
    detection: imageDetection({
      imageId: experimentObservationImages.imageId,
      version: effectiveExperimentVersion,
    }),
  };
}

type DayReadings = ReturnType<typeof dayReadings>;

function onTheirDays<Query extends PgSelect>(query: Query) {
  return query
    .innerJoin(
      experiments,
      eq(experiments.id, experimentObservationImages.experimentId),
    )
    .innerJoin(models, eq(models.id, experiments.modelId))
    .leftJoin(modelVersions, eq(modelVersions.id, effectiveExperimentVersion));
}

function withReadings<Query extends PgSelect>(
  query: Query,
  { model, detection }: DayReadings,
) {
  return detection
    .join(model.join(query))
    .leftJoin(inferenceTasks, atReadingTask());
}

function atReadingTask() {
  return and(
    eq(inferenceTasks.imageId, experimentObservationImages.imageId),
    eq(inferenceTasks.modelVersionId, effectiveExperimentVersion),
  );
}

const canInfer = versionCanInfer();
const taskFailed = sql<boolean>`${canInfer} and ${taskHasFailed()}`;

interface ReadingFacts {
  reviewed: SQL;
  detected: SQL;
}

function factsOf({ model, detection }: DayReadings): ReadingFacts {
  return {
    reviewed: model.complete,
    detected: detection.detected,
  };
}

function imageState({ reviewed, detected }: ReadingFacts) {
  return sql<ImageAnalysisState>`case
    when ${reviewed} then 'reviewed'
    when ${taskFailed} then 'failed'
    when ${detected} then 'analyzed'
    when ${canInfer} then 'pending'
    else 'unread' end`;
}

// Expressed as WHERE predicates rather than CASE branches so Postgres can plan anti-joins.
function pending({ reviewed, detected }: ReadingFacts) {
  return and(
    isNull(experiments.archivedAt),
    not(reviewed),
    canInfer,
    not(taskHasFailed()),
    not(detected),
  );
}

const cellFields = {
  id: experimentObservationImages.id,
  unit: experimentObservationImages.unitId,
  observation: experimentObservationImages.observationId,
  digest: experimentObservationImages.imageId,
  filename: experimentObservationImages.filename,
  detectionClasses: sql<
    string[]
  >`coalesce(${modelVersions.classes}, '[]'::jsonb)`,
};

/**
 * An active experiment follows live evidence; an archived one reads what it pinned. A read that
 * names its units also summarizes their box scores. Larger reads leave them out unless asked,
 * because the scores are only in the stored detections.
 */
export function listImageCells(
  experiment: Pick<Experiment, "id" | "archivedAt">,
  db: Executor,
  scope: RecordScope,
  scored = typeof scope.units === "object" && "units" in scope.units,
): Promise<ObservationImageCell[]> {
  const inScope = recordsIn(experimentObservationImages, experiment.id, scope);
  return experiment.archivedAt === null
    ? followedCells(db, inScope, scored)
    : pinnedCells(db, inScope, scored);
}

const unscored = sql<DetectionUncertainty | null>`null`;

async function pinnedCells(
  db: Executor,
  inScope: SQL | undefined,
  scored: boolean,
) {
  const pin = experimentArchivedImagePins;
  return db
    .select({
      ...cellFields,
      state: sql<ImageAnalysisState>`case
        when ${pin.revisionId} is not null then 'reviewed'
        when ${pin.detection} is not null then 'analyzed'
        else 'unread' end`,
      detectionTally: pin.detectionTally,
      uncertainty: scored
        ? sql<DetectionUncertainty | null>`case when ${pin.revisionId} is null then ${detectionUncertainty(pin.detection)} end`
        : unscored,
      annotationTally: annotationRevisions.tally,
      annotationRevisionId: pin.revisionId,
      hasPendingAi: sql<boolean>`false`,
      error: sql<string | null>`null`,
      unclear: pin.unclear,
    })
    .from(experimentObservationImages)
    .innerJoin(pin, atArchivedPin())
    .innerJoin(
      experiments,
      eq(experiments.id, experimentObservationImages.experimentId),
    )
    .leftJoin(annotationRevisions, eq(annotationRevisions.id, pin.revisionId))
    .leftJoin(modelVersions, eq(modelVersions.id, experiments.pinnedVersionId))
    .where(inScope);
}

async function followedCells(
  db: Executor,
  inScope: SQL | undefined,
  scored: boolean,
) {
  const readings = dayReadings();
  return withReadings(
    onTheirDays(
      db
        .select({
          ...cellFields,
          state: imageState(factsOf(readings)),
          detectionTally: sql<Tally | null>`case when ${taskFailed} then null else ${readings.detection.detectionTally} end`,
          uncertainty: scored
            ? sql<DetectionUncertainty | null>`case when not ${readings.model.complete} and not (${taskFailed}) then ${readings.detection.uncertainty} end`
            : unscored,
          hasPendingAi: readings.model.hasPendingAi,
          annotationTally: readings.model.annotationTally,
          annotationRevisionId: sql<
            string | null
          >`case when ${readings.model.complete} then ${readings.model.revisionId} end`,
          error: sql<
            string | null
          >`case when ${taskFailed} then ${inferenceTasks.error} else null end`,
          unclear: images.unclear,
        })
        .from(experimentObservationImages)
        .innerJoin(images, eq(images.id, experimentObservationImages.imageId))
        .$dynamic(),
    ),
    readings,
  ).where(inScope);
}

// Waiting count runs as a separate query so `pending()` executes as anti-joins.
export async function countPhotographs(
  experimentId: string,
  db: Executor,
): Promise<{ byDay: Map<string, number>; progress: ExperimentProgress }> {
  const inExperiment = eq(
    experimentObservationImages.experimentId,
    experimentId,
  );
  const [held, [waiting]] = await Promise.all([
    db
      .select({
        observation: experimentObservationImages.observationId,
        photographs: count(),
      })
      .from(experimentObservationImages)
      .where(inExperiment)
      .groupBy(experimentObservationImages.observationId),
    onTheirDays(
      db
        .select({
          waiting: count(),
          waitingDigest: sql<string>`md5(coalesce(string_agg(${experimentObservationImages.id}::text, ',' order by ${experimentObservationImages.id}), ''))`,
        })
        .from(experimentObservationImages)
        .$dynamic(),
    )
      .leftJoin(inferenceTasks, atReadingTask())
      .where(
        and(
          inExperiment,
          pending({
            reviewed: hasConfirmedAnnotation(
              experimentObservationImages.imageId,
              experiments.modelId,
            ),
            detected: hasFreshOutcome(
              experimentObservationImages.imageId,
              effectiveExperimentVersion,
            ),
          }),
        ),
      ),
  ]);
  return {
    byDay: new Map(held.map((row) => [row.observation, row.photographs])),
    progress: {
      photographs: held.reduce((sum, row) => sum + row.photographs, 0),
      ...waiting!,
    },
  };
}

export async function experimentRecords(
  design: ExperimentDesign,
  db: Executor,
  scope: UnitScope = "all",
  window?: UnitWindow,
  query?: string,
): Promise<ExperimentRecords> {
  const experimentId = design.experiment.id;
  const units = await listUnits(experimentId, db, scope, window, query);
  if (units.length === 0) {
    return { ...design, units: [], images: [], manualReadings: [] };
  }
  const records: RecordScope = {
    units: query?.trim()
      ? { units: units.map((unit) => unit.id) }
      : scopeOfRead(scope, window, units),
  };
  const [images, manualReadings] = await Promise.all([
    listImageCells(design.experiment, db, records),
    listManualReadings(experimentId, db, records),
  ]);
  return { ...design, units, images, manualReadings };
}
