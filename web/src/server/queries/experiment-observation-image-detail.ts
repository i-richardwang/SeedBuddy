import { and, eq, sql } from "drizzle-orm";

import type { ExperimentObservationImageDetail } from "../../domain/experiments/read-model";
import type { ObservationImageRef } from "../../domain/experiments/schema";
import {
  atImageUnit,
  atObservationImage,
  listObservations,
  requireObservation,
  toExperiment,
} from "../experiments/public";
import { imageDishState } from "../images/public";
import { effectiveExperimentVersion } from "../inference/public";
import { type Executor, inSnapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  experimentUnits,
  images,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";
import { toModel } from "../models/public";
import { readReview } from "../readings/public";

export function experimentObservationImageDetail(
  ref: ObservationImageRef,
  db?: Executor,
): Promise<ExperimentObservationImageDetail | null> {
  return inSnapshot(db, (db) => readObservationImage(ref, db));
}

async function readObservationImage(
  ref: ObservationImageRef,
  db: Executor,
): Promise<ExperimentObservationImageDetail | null> {
  const [row] = await db
    .select({
      observationImage: experimentObservationImages,
      experiment: experiments,
      unit: experimentUnits,
      model: models,
      taskStatus: inferenceTasks.status,
      taskError: inferenceTasks.error,
      versionId: modelVersions.id,
      canInfer: sql<boolean>`${modelVersions.artifact} is not null and ${modelVersions.retiredAt} is null`,
      unclear: images.unclear,
      width: images.width,
      height: images.height,
      dishAnalysis: images.dishAnalysis,
      dishOverride: images.dishOverride,
    })
    .from(experimentObservationImages)
    .innerJoin(images, eq(images.id, experimentObservationImages.imageId))
    .innerJoin(
      experiments,
      eq(experiments.id, experimentObservationImages.experimentId),
    )
    .innerJoin(models, eq(models.id, experiments.modelId))
    .leftJoin(modelVersions, eq(modelVersions.id, effectiveExperimentVersion))
    .innerJoin(experimentUnits, atImageUnit())
    .leftJoin(
      inferenceTasks,
      and(
        eq(inferenceTasks.imageId, experimentObservationImages.imageId),
        eq(inferenceTasks.modelVersionId, modelVersions.id),
      ),
    )
    .where(atObservationImage(ref.experiment, ref.observationImage));
  if (!row) return null;
  const experiment = toExperiment(row.experiment);
  const [observation, review] = await Promise.all([
    listObservations(ref.experiment, db).then((observations) =>
      requireObservation(observations, row.observationImage.observationId),
    ),
    readReview(
      { digest: row.observationImage.imageId, modelId: row.model.id },
      row.observationImage.filename,
      db,
      row.versionId,
    ),
  ]);
  if (!review) return null;
  return {
    ref,
    experimentName: experiment.name,
    unit: {
      id: row.unit.id,
      code: row.unit.code,
      treatment: row.unit.treatmentId,
    },
    observation,
    model: toModel(row.model),
    review,
    effectiveVersionId: row.versionId,
    canInfer: row.canInfer,
    failure:
      row.canInfer && row.taskStatus === "failed" && row.versionId
        ? {
            digest: row.observationImage.imageId,
            versionId: row.versionId,
            error: row.taskError ?? null,
          }
        : null,
    dish: imageDishState(row),
    unclear: row.unclear,
  };
}
