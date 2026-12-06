import { and, count, countDistinct, eq, gt, gte, inArray } from "drizzle-orm";

import { ACTIVE_TRAINING_RUN_STATUSES } from "../../domain/training/schema";
import { WORKER_ONLINE_SECONDS } from "../../domain/workers/presence";
import { pendingImageCount } from "../annotations/public";
import { taskIsScheduled, versionCanInfer } from "../inference/public";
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
      [busy],
      inference,
      activeTrainingRuns,
      pendingAiImages,
      photos,
    ] = await Promise.all([
      db.$count(workerSessions, online),
      db
        .select({ n: countDistinct(trainingJobs.workerId) })
        .from(trainingJobs)
        .innerJoin(
          workerSessions,
          and(
            eq(workerSessions.workerId, trainingJobs.workerId),
            eq(workerSessions.sessionId, trainingJobs.sessionId),
          ),
        )
        .where(
          and(
            online,
            eq(trainingJobs.status, "running"),
            gt(trainingJobs.leaseExpiresAt, at),
          ),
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
            taskIsScheduled,
            inArray(inferenceTasks.status, ["running", "queued", "failed"]),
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
      busyTrainingWorkers: busy!.n,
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
