import { eq, getTableColumns } from "drizzle-orm";

import type { TrainingRecord } from "../../domain/training/read-model";
import {
  type TrainingRecipe,
  type TrainingRun,
  trainingRunSchema,
} from "../../domain/training/schema";
import type { Executor } from "../infra/db/client";
import { trainingJobs, trainingRecords } from "../infra/db/schema";

export const jobFields = {
  ...getTableColumns(trainingJobs),
  snapshotId: trainingRecords.snapshotId,
  createdAt: trainingRecords.createdAt,
  recipe: trainingRecords.recipe,
};
export const jobRecord = eq(trainingJobs.id, trainingRecords.id);
export function selectTrainingJob(db: Executor) {
  return db
    .select(jobFields)
    .from(trainingJobs)
    .innerJoin(trainingRecords, jobRecord);
}

export function toTrainingRun(
  row: typeof trainingJobs.$inferSelect & {
    snapshotId: string | null;
    createdAt: Date;
    recipe: TrainingRecipe;
  },
): TrainingRun {
  const state = (() => {
    switch (row.status) {
      case "paused":
      case "cancelled":
      case "queued":
        return { status: row.status };
      case "running":
        return {
          status: row.status,
          workerId: row.workerId,
          sessionId: row.sessionId,
          leaseExpiresAt: row.leaseExpiresAt?.toISOString(),
          phase: row.phase,
          progress: row.progress,
        };
      case "succeeded":
        return { status: row.status, modelVersionId: row.modelVersionId };
      case "failed":
        return { status: row.status, error: row.error };
    }
  })();
  return trainingRunSchema.parse({
    kind: "managed",

    id: row.id,
    modelId: row.modelId,
    snapshotId: row.snapshotId,
    createdAt: row.createdAt.toISOString(),
    attempt: row.attempt,
    targetWorkerId: row.targetWorkerId,
    lastProgressAt: row.lastProgressAt?.toISOString() ?? null,
    checkpoint: row.checkpoint,
    recipe: row.recipe,
    state,
  });
}

export function toTrainingRecord(
  record: typeof trainingRecords.$inferSelect,
  job: typeof trainingJobs.$inferSelect | null,
): TrainingRecord {
  if (job)
    return {
      kind: "managed",
      scopeLabel: job.scopeLabel,
      presetId: job.presetId,
      run: toTrainingRun({
        ...job,
        snapshotId: record.snapshotId,
        createdAt: record.createdAt,
        recipe: record.recipe,
      }),
    };
  if (!record.externalCorpus)
    throw new Error("Managed training record has no job");
  return {
    kind: "offline",
    run: {
      kind: "offline",
      id: record.id,
      modelId: record.modelId,
      createdAt: record.createdAt.toISOString(),
      recipe: record.recipe,
      externalCorpus: record.externalCorpus,
    },
  };
}
