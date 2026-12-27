import { and, count, eq, isNull, not, type SQL, sql } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";

import type { DetectionUncertainty } from "../../domain/detection/uncertainty";
import type {
  ExperimentDesign,
  ExperimentProgress,
  ExperimentRecords,
  ObservationImageCell,
} from "../../domain/experiments/read-model";
import type { ImageAnalysisState } from "../../domain/experiments/schema";
import type { DishCircle } from "../../domain/images/coverage";
import type { Tally } from "../../domain/models/classes";
import {
  listManualReadings,
  listUnits,
  type RecordScope,
  recordsIn,
  scopeOfRead,
  type UnitScope,
  type UnitWindow,
} from "../experiments/public";
import { dishCircleSql } from "../images/public";
import {
  detectionIsShown,
  effectiveExperimentVersion,
  hasFreshOutcome,
  taskHasFailed,
  versionCanInfer,
} from "../inference/public";
import type { Executor } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  images,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";
import {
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

/**
 * What photographs read now. A read that names its units also summarizes their box scores. Larger
 * reads leave them out unless asked, because the scores are only in the stored detections.
 */
export async function listImageCells(
  experiment: string,
  db: Executor,
  scope: RecordScope,
  scored = typeof scope.units === "object" && "units" in scope.units,
): Promise<ObservationImageCell[]> {
  const readings = dayReadings();
  const shown = detectionIsShown(readings.detection.detected);
  return withReadings(
    onTheirDays(
      db
        .select({
          id: experimentObservationImages.id,
          unit: experimentObservationImages.unitId,
          observation: experimentObservationImages.observationId,
          digest: experimentObservationImages.imageId,
          filename: experimentObservationImages.filename,
          state: imageState(factsOf(readings)),
          detectionTally: sql<Tally | null>`case when ${shown} then ${readings.detection.detectionTally} end`,
          detectionClasses: sql<
            string[]
          >`coalesce(${modelVersions.classes}, '[]'::jsonb)`,
          detectionVersionId: sql<
            string | null
          >`case when ${shown} then ${modelVersions.id} end`,
          framingDigest: sql<
            string | null
          >`case when ${shown} then ${readings.detection.framingDigest} end`,
          uncertainty: scored
            ? sql<DetectionUncertainty | null>`case when not ${readings.model.complete} and ${shown} then ${readings.detection.uncertainty} end`
            : sql<DetectionUncertainty | null>`null`,
          hasPendingAi: readings.model.hasPendingAi,
          annotationTally: readings.model.annotationTally,
          annotationRevisionId: sql<
            string | null
          >`case when ${readings.model.complete} then ${readings.model.revisionId} end`,
          error: sql<
            string | null
          >`case when ${taskFailed} then ${inferenceTasks.error} else null end`,
          unclear: images.unclear,
          dish: sql<DishCircle | null>`case when ${models.area} = 'dish' then ${dishCircleSql()} end`,
        })
        .from(experimentObservationImages)
        .innerJoin(images, eq(images.id, experimentObservationImages.imageId))
        .$dynamic(),
    ),
    readings,
  ).where(recordsIn(experimentObservationImages, experiment, scope));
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

/** What an active experiment's result rests on now. An archived one keeps its result instead. */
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
    listImageCells(experimentId, db, records),
    listManualReadings(experimentId, db, records),
  ]);
  return { ...design, units, images, manualReadings };
}
