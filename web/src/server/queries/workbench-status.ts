import { and, count, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { ACTIVE_TRAINING_RUN_STATUSES } from "../../domain/training/schema";
import { WORKER_ONLINE_SECONDS } from "../../domain/workers/presence";
import { pendingImageCount } from "../annotations/public";
import { currentTaskStatus, versionCanInfer } from "../inference/public";
import { operationTime, snapshot } from "../infra/db/client";
import {
  inferenceTasks,
  modelVersions,
  photoInbox,
  trainingJobs,
  workerSessions,
} from "../infra/db/schema";

export function workbenchStatus(user: string, suppliedAt?: Date) {
  return snapshot(async (db) => {
    const at = await operationTime(db, suppliedAt);
    const online = gte(
      workerSessions.lastSeenAt,
      new Date(at.getTime() - WORKER_ONLINE_SECONDS * 1000),
    );
    const [
      onlineWorkers,
      busyTrainingWorkers,
      inference,
      activeTrainingRuns,
      pendingAiImages,
      photos,
    ] = await Promise.all([
      db.$count(workerSessions, online),
      db.$count(
        workerSessions,
        and(online, sql`${workerSessions.slot}->>'kind' = 'training'`),
      ),
      db
        .select({ status: inferenceTasks.status, n: count() })
        .from(inferenceTasks)
        .innerJoin(
          modelVersions,
          eq(modelVersions.id, inferenceTasks.modelVersionId),
        )
        .where(
          and(
            versionCanInfer(),
            ne(inferenceTasks.status, "succeeded"),
            isNotNull(currentTaskStatus()),
          ),
        )
        .groupBy(inferenceTasks.status),
      db.$count(
        trainingJobs,
        inArray(trainingJobs.status, [...ACTIVE_TRAINING_RUN_STATUSES]),
      ),
      pendingImageCount(undefined, db),
      db.$count(photoInbox, eq(photoInbox.ownerId, user)),
    ]);
    return {
      onlineWorkers,
      busyTrainingWorkers,
      failedInference: inference.find((row) => row.status === "failed")?.n ?? 0,
      queuedInference: inference.reduce(
        (total, row) => total + (row.status === "failed" ? 0 : row.n),
        0,
      ),
      activeTrainingRuns,
      pendingAiImages,
      unplacedPhotos: photos,
    };
  });
}
