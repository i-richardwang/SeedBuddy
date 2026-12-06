import { and, count, eq, isNull, not, type SQL, sql } from "drizzle-orm";
import type { PgSelect } from "drizzle-orm/pg-core";

import type {
  ExperimentDesign,
  ExperimentProgress,
  ExperimentRecords,
  ObservationImageCell,
} from "../../domain/experiments/read-model";
import type { ImageAnalysisState } from "../../domain/experiments/schema";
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
import {
  effectiveExperimentVersion,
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
  hasDetection,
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
const taskFailed = sql<boolean>`${canInfer} and ${inferenceTasks.status} = 'failed'`;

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
    when ${experiments.archivedAt} is null and ${canInfer} then 'pending'
    else 'unread' end`;
}

// Expressed as WHERE predicates rather than CASE branches so Postgres can plan anti-joins.
function pending({ reviewed, detected }: ReadingFacts) {
  return and(
    isNull(experiments.archivedAt),
    not(reviewed),
    canInfer,
    sql`${inferenceTasks.status} is distinct from 'failed'`,
    not(detected),
  );
}

export async function listImageCells(
  experimentId: string,
  db: Executor,
  scope: RecordScope,
): Promise<ObservationImageCell[]> {
  const readings = dayReadings();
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
          detectionTally: sql<Tally | null>`case when ${taskFailed} then null else ${readings.detection.detectionTally} end`,
          detectionClasses: sql<
            string[]
          >`coalesce(${modelVersions.classes}, '[]'::jsonb)`,
          hasPendingAi: readings.model.hasPendingAi,
          annotationTally: readings.model.annotationTally,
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
  ).where(recordsIn(experimentObservationImages, experimentId, scope));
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
        .select({ waiting: count() })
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
            detected: hasDetection(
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
      waiting: waiting!.waiting,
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
    listImageCells(experimentId, db, records),
    listManualReadings(experimentId, db, records),
  ]);
  return { ...design, units, images, manualReadings };
}
