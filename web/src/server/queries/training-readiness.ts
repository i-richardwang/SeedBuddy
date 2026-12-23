import { and, eq, exists, gt, lte, notExists, or } from "drizzle-orm";

import type { TrainingReadiness } from "../../domain/corpus/read-model";
import type { Executor } from "../infra/db/client";
import {
  annotationHeads,
  annotationRevisions,
  modelSamples,
} from "../infra/db/schema";
import { activeTrainingRun, latestTrainingTime } from "../training/public";
import { listTrainingWorkerOverviews } from "./list-training-worker-overviews";

export async function trainingReadiness(
  modelId: string,
  user: string,
  at: Date,
  db: Executor,
): Promise<TrainingReadiness> {
  const [active, workers] = await Promise.all([
    activeTrainingRun(modelId, db),
    listTrainingWorkerOverviews(user, at, db),
  ]);
  return { active, workers };
}

export async function reviewedSinceLastRun(modelId: string, db: Executor) {
  const cutoff = await latestTrainingTime(modelId, db);
  const confirmedBefore =
    cutoff &&
    db
      .select({ id: annotationRevisions.id })
      .from(annotationRevisions)
      .where(
        and(
          eq(annotationRevisions.modelId, modelSamples.modelId),
          eq(annotationRevisions.imageId, modelSamples.imageId),
          eq(annotationRevisions.complete, true),
          lte(annotationRevisions.createdAt, cutoff),
        ),
      );
  return db.$count(
    modelSamples,
    and(
      eq(modelSamples.modelId, modelId),
      exists(
        db
          .select({ id: annotationHeads.imageId })
          .from(annotationHeads)
          .where(
            and(
              eq(annotationHeads.modelId, modelSamples.modelId),
              eq(annotationHeads.imageId, modelSamples.imageId),
              eq(annotationHeads.complete, true),
            ),
          ),
      ),
      cutoff && confirmedBefore
        ? or(gt(modelSamples.addedAt, cutoff), notExists(confirmedBefore))
        : undefined,
    ),
  );
}
