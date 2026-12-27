import { and, eq, sql } from "drizzle-orm";

import type { ExperimentObservationImageDetail } from "../../domain/experiments/read-model";
import type { ObservationImageRef } from "../../domain/experiments/schema";
import {
  atImageUnit,
  atObservationImage,
  type KeptResult,
  listObservations,
  readArchivedResult,
  readKeptPhotograph,
  requireObservation,
} from "../experiments/public";
import { imageDishState } from "../images/public";
import {
  effectiveExperimentVersion,
  taskHasFailed,
  versionCanInfer,
} from "../inference/public";
import { type Executor, inSnapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  experimentUnits,
  images,
  inferenceTasks,
  modelSamples,
  models,
  modelVersions,
} from "../infra/db/schema";
import { toModel } from "../models/public";
import { readReview } from "../readings/public";
import { imageStamp } from "./stamps";

type Evidence = Pick<
  ExperimentObservationImageDetail,
  | "model"
  | "review"
  | "failure"
  | "dish"
  | "unclear"
  | "stamp"
  | "effectiveVersionId"
  | "canInfer"
>;

export function experimentObservationImageDetail(
  ref: ObservationImageRef,
  db?: Executor,
  archive?: KeptResult | null,
): Promise<ExperimentObservationImageDetail | null> {
  return inSnapshot(db, (db) => readObservationImage(ref, db, archive));
}

function observationImageRows(ref: ObservationImageRef, db: Executor) {
  return db
    .select({
      observationImage: experimentObservationImages,
      experimentName: experiments.name,
      archivedAt: experiments.archivedAt,
      archivedReleaseId: experiments.archivedReleaseId,
      unit: experimentUnits,
      model: models,
      taskFailed: taskHasFailed(),
      taskError: inferenceTasks.error,
      versionId: modelVersions.id,
      canInfer: versionCanInfer(),
      validation: sql<boolean>`coalesce(${modelSamples.split} = 'val', false)`,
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
      modelSamples,
      and(
        eq(modelSamples.imageId, experimentObservationImages.imageId),
        eq(modelSamples.modelId, models.id),
      ),
    )
    .leftJoin(
      inferenceTasks,
      and(
        eq(inferenceTasks.imageId, experimentObservationImages.imageId),
        eq(inferenceTasks.modelVersionId, modelVersions.id),
      ),
    )
    .where(atObservationImage(ref.experiment, ref.observationImage));
}

type Row = Awaited<ReturnType<typeof observationImageRows>>[number];

async function readFollowedEvidence(
  row: Row,
  db: Executor,
): Promise<Evidence | null> {
  const { imageId, filename } = row.observationImage;
  const image = { digest: imageId, modelId: row.model.id };
  const [review, stamp] = await Promise.all([
    readReview(image, filename, db, row.versionId),
    imageStamp(image, row.versionId, db),
  ]);
  return (
    review && {
      model: toModel(row.model),
      stamp,
      review: { ...review, validation: row.validation },
      failure:
        row.canInfer && row.taskFailed && row.versionId
          ? { digest: imageId, versionId: row.versionId, error: row.taskError }
          : null,
      dish: imageDishState(row),
      unclear: row.unclear,
      effectiveVersionId: row.versionId,
      canInfer: row.canInfer,
    }
  );
}

/** What the archived experiment kept; later changes to the shared image do not reach it. */
async function readKeptEvidence(
  row: Row,
  db: Executor,
  archive?: KeptResult | null,
): Promise<Evidence | null> {
  const { experimentId, imageId, filename } = row.observationImage;
  // The unit page has already read this release, including the class order that colors its boxes.
  const [kept, release] = await Promise.all([
    readKeptPhotograph(experimentId, imageId, db),
    archive?.release.id === row.archivedReleaseId
      ? archive
      : readArchivedResult(experimentId, db),
  ]);
  if (!release) return null;
  const { model } = release.result.design;
  return (
    kept && {
      model,
      stamp: null,
      review: {
        ref: { digest: imageId, modelId: model.id },
        filename,
        width: row.width,
        height: row.height,
        revisionId: kept.revisionId,
        complete: kept.revisionId !== null,
        annotation: kept.annotation,
        detection: kept.detection,
        progress: null,
        pendingAi: [],
        pendingScan: null,
        validation: false,
      },
      failure: null,
      dish: null,
      unclear: kept.unclear,
      effectiveVersionId: release.result.design.effectiveVersionId,
      canInfer: false,
    }
  );
}

async function readObservationImage(
  ref: ObservationImageRef,
  db: Executor,
  archive?: KeptResult | null,
): Promise<ExperimentObservationImageDetail | null> {
  const [row] = await observationImageRows(ref, db);
  if (!row) return null;
  const [observation, evidence] = await Promise.all([
    listObservations(ref.experiment, db).then((observations) =>
      requireObservation(observations, row.observationImage.observationId),
    ),
    row.archivedAt
      ? readKeptEvidence(row, db, archive)
      : readFollowedEvidence(row, db),
  ]);
  if (!evidence) return null;
  return {
    ref,
    experimentName: row.experimentName,
    unit: {
      id: row.unit.id,
      code: row.unit.code,
      treatment: row.unit.treatmentId,
    },
    observation,
    ...evidence,
  };
}
