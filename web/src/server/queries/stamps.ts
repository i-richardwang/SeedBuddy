import { and, eq, sql } from "drizzle-orm";

import type { AnnotationRef } from "../../domain/annotation/schema";
import type { ObservationImageRef } from "../../domain/experiments/schema";
import type { ModelTab } from "../../domain/models/read-model";
import {
  isTrainingRunResumable,
  type TrainingRun,
} from "../../domain/training/schema";
import { trainingRunStall } from "../../domain/training/stall";
import {
  activeAnnotationRuns,
  pendingProposalsDigest,
} from "../annotations/public";
import { sampleProgress } from "../corpus/public";
import { atObservationImage } from "../experiments/public";
import { imageDishState } from "../images/public";
import {
  currentTaskStatus,
  effectiveExperimentVersion,
} from "../inference/public";
import { type Executor, operationTime, snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  images,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { imageDetection, imageReadings } from "../readings/public";
import {
  activeTrainingRun,
  latestTrainingEpoch,
  readTrainingRun,
  trainingRunIsHeld,
} from "../training/public";
import { comparisonProgress } from "./find-version-comparisons";

/*
 * A stamp digests what a page is waiting to see change. The page's loader takes it in its own
 * snapshot, and while something is pending the page asks for it again and reloads only when it
 * differs. Both sides call the same function here, so a reload always catches up.
 */

/** One image as a model version reads it: detection, task, annotation, proposals and dish. */
export async function imageStamp(
  { modelId, digest }: AnnotationRef,
  versionId: string | null,
  db: Executor,
): Promise<string | null> {
  const readings = imageReadings({ imageId: images.id, modelId });
  const detection = imageDetection({
    imageId: images.id,
    version: sql`${versionId}::text`,
  });
  const [row] = await detection
    .join(
      readings.join(
        db
          .select({
            revisionId: readings.revisionId,
            complete: readings.complete,
            progress: readings.progress,
            proposals: pendingProposalsDigest(modelId, images.id),
            detected: detection.detected,
            task: currentTaskStatus(),
            error: inferenceTasks.error,
            unclear: images.unclear,
            width: images.width,
            height: images.height,
            dishAnalysis: images.dishAnalysis,
            dishOverride: images.dishOverride,
          })
          .from(images)
          .leftJoin(
            inferenceTasks,
            and(
              eq(inferenceTasks.imageId, images.id),
              eq(inferenceTasks.modelVersionId, sql`${versionId}::text`),
            ),
          )
          .$dynamic(),
      ),
    )
    .where(eq(images.id, digest));
  if (!row) return null;
  const { width, height, dishAnalysis, dishOverride, ...facts } = row;
  return documentDigest({
    ...facts,
    versionId,
    dish: imageDishState({ width, height, dishAnalysis, dishOverride }),
  });
}

/** For the image page, which reads with `version` or the model's current one. */
export function annotationImageStamp({
  version,
  ...ref
}: AnnotationRef & { version?: string }): Promise<string | null> {
  return snapshot(async (db) => {
    const [reader] = await db
      .select({ selected: modelVersions.id, current: models.currentVersionId })
      .from(models)
      .leftJoin(
        modelVersions,
        and(
          eq(modelVersions.modelId, models.id),
          eq(modelVersions.id, version ?? ""),
        ),
      )
      .where(eq(models.id, ref.modelId));
    return reader
      ? imageStamp(ref, reader.selected ?? reader.current, db)
      : null;
  });
}

/** For the unit page. An archived experiment is frozen, so it has nothing to wait for. */
export function observationImageStamp(
  ref: ObservationImageRef,
): Promise<string | null> {
  return snapshot(async (db) => {
    const [photo] = await db
      .select({
        digest: experimentObservationImages.imageId,
        modelId: experiments.modelId,
        versionId: sql<string | null>`${effectiveExperimentVersion}`,
        archivedAt: experiments.archivedAt,
      })
      .from(experimentObservationImages)
      .innerJoin(
        experiments,
        eq(experiments.id, experimentObservationImages.experimentId),
      )
      .innerJoin(models, eq(models.id, experiments.modelId))
      .where(atObservationImage(ref.experiment, ref.observationImage));
    return photo && !photo.archivedAt
      ? imageStamp(photo, photo.versionId, db)
      : null;
  });
}

async function runFacts(run: TrainingRun, at: Date, db: Executor) {
  const [epoch, held] = await Promise.all([
    latestTrainingEpoch(run.id, run.attempt, db),
    run.state.status === "running" && trainingRunIsHeld(run.id, at, db),
  ]);
  return { run, epoch, stall: trainingRunStall(run, { at, held }) };
}

/** For the page of one run, including the run that blocks it from resuming. */
export async function trainingRunProgress(
  run: TrainingRun,
  at: Date,
  db: Executor,
) {
  const [facts, blocking] = await Promise.all([
    runFacts(run, at, db),
    isTrainingRunResumable(run) ? activeTrainingRun(run.modelId, db) : null,
  ]);
  const blockedByRunId = blocking?.id ?? null;
  return {
    stamp: documentDigest({ ...facts, blockedBy: blockedByRunId }),
    stall: facts.stall,
    blockedByRunId,
  };
}

export function readTrainingRunStamp(
  modelId: string,
  runId: string,
): Promise<string | null> {
  return snapshot(async (db) => {
    const run = await readTrainingRun(runId, db);
    return run?.modelId === modelId
      ? (await trainingRunProgress(run, await operationTime(db), db)).stamp
      : null;
  });
}

/** For one tab of the model page. */
export async function modelStamp(
  modelId: string,
  tab: ModelTab,
  at: Date,
  db: Executor,
): Promise<string | null> {
  switch (tab) {
    case "versions": {
      const [active, comparisons] = await Promise.all([
        activeTrainingRun(modelId, db),
        comparisonProgress(modelId, db),
      ]);
      return documentDigest({
        training: active && (await runFacts(active, at, db)),
        comparisons,
      });
    }
    case "samples":
      return sampleProgress(modelId, db);
    case "review": {
      const [runs, [waiting]] = await Promise.all([
        activeAnnotationRuns(modelId, db),
        db
          .select({ proposals: pendingProposalsDigest(modelId) })
          .from(sql`(select 1) as one`),
      ]);
      return documentDigest({ runs, ...waiting });
    }
    case "experiments":
      return null;
  }
}

export function readModelStamp(
  modelId: string,
  tab: ModelTab,
): Promise<string | null> {
  return snapshot(async (db) =>
    modelStamp(modelId, tab, await operationTime(db), db),
  );
}
