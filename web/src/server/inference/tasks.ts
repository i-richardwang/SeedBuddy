import { and, asc, eq, gt, isNotNull, not, sql } from "drizzle-orm";

import type { InferenceTarget } from "../../domain/inference/assignments";
import { InferenceAttemptConflictError } from "../../domain/inference/errors";
import type { InferenceFailure } from "../../domain/inference/tasks";
import { inferenceTaskSchema } from "../../domain/inference/tasks";
import {
  type Executor,
  inTransaction,
  operationTime,
  snapshot,
  transaction,
} from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  inferenceAttempts,
  inferenceOutcomes,
  inferenceTasks,
  modelVersions,
} from "../infra/db/schema";
import { leaseIsHeld } from "../workers/public";
import { materializeInferenceDemand } from "./demand";
import { INFERENCE_MAX_ATTEMPTS, retryDelaySeconds } from "./policy";
import { runnableVersion, taskIsScheduled } from "./reading-sql";

export type Task = typeof inferenceTasks.$inferSelect;
export type Attempt = typeof inferenceAttempts.$inferSelect;

export function taskKey(target: InferenceTarget) {
  return and(
    eq(inferenceTasks.imageId, target.digest),
    eq(inferenceTasks.modelVersionId, target.versionId),
  );
}
export function attemptKey(target: InferenceTarget, attempt: number) {
  return and(
    eq(inferenceAttempts.imageId, target.digest),
    eq(inferenceAttempts.modelVersionId, target.versionId),
    eq(inferenceAttempts.attempt, attempt),
  );
}
export function attemptIsActive(at: Date) {
  return sql`(${eq(inferenceAttempts.status, "running")} and ${leaseIsHeld(inferenceAttempts, at)} and ${gt(inferenceAttempts.deadlineAt, at)})`;
}
export async function lockInferenceTask(
  target: InferenceTarget,
  db: Executor,
): Promise<Task> {
  const [task] = await db
    .select()
    .from(inferenceTasks)
    .where(and(taskKey(target), taskIsScheduled))
    .for("update");
  if (!task)
    throw new InferenceAttemptConflictError("Inference task does not exist");
  return task;
}

export async function finishFailedAttempt(
  task: Task,
  attempt: Attempt,
  failure: InferenceFailure,
  at: Date,
  db: Executor,
): Promise<void> {
  const target = { digest: task.imageId, versionId: task.modelVersionId };
  await db
    .update(inferenceAttempts)
    .set({ status: "failed", finishedAt: at, failure })
    .where(attemptKey(target, attempt.attempt));
  const terminal =
    failure.code === "invalid_input" ||
    task.attemptsInCycle >= INFERENCE_MAX_ATTEMPTS;
  await db
    .update(inferenceTasks)
    .set({
      status: terminal ? "failed" : "queued",
      finishedAt: terminal ? at : null,
      error: failure.message,
      availableAt: new Date(
        at.getTime() + retryDelaySeconds(task.attemptsInCycle) * 1000,
      ),
    })
    .where(taskKey(target));
}

async function expireInferenceAttempts(
  db: Executor,
  at: Date,
): Promise<number> {
  const rows = await db
    .select({ task: inferenceTasks })
    .from(inferenceTasks)
    .innerJoin(
      inferenceAttempts,
      and(
        eq(inferenceTasks.imageId, inferenceAttempts.imageId),
        eq(inferenceTasks.modelVersionId, inferenceAttempts.modelVersionId),
        eq(inferenceTasks.attempt, inferenceAttempts.attempt),
      ),
    )
    .where(and(eq(inferenceTasks.status, "running"), not(attemptIsActive(at))))
    .orderBy(asc(inferenceTasks.modelVersionId), asc(inferenceTasks.imageId))
    .for("update", { of: inferenceTasks, skipLocked: true });
  let expired = 0;
  for (const { task } of rows) {
    // A renewal can commit between the candidate scan and acquisition of the task lock.
    const target = { digest: task.imageId, versionId: task.modelVersionId };
    const [attempt] = await db
      .select()
      .from(inferenceAttempts)
      .where(
        and(
          attemptKey(target, task.attempt),
          eq(inferenceAttempts.status, "running"),
          not(attemptIsActive(at)),
        ),
      );
    if (!attempt) continue;
    const code =
      attempt.deadlineAt <= at
        ? "timeout"
        : attempt.leaseExpiresAt <= at
          ? "lease_expired"
          : "session_replaced";
    await finishFailedAttempt(
      task,
      attempt,
      {
        code,
        message:
          code === "timeout"
            ? "Inference execution exceeded its deadline"
            : code === "lease_expired"
              ? "Worker did not renew its inference lease"
              : "Worker session ended",
      },
      at,
      db,
    );
    expired += 1;
  }
  return expired;
}

export async function maintainInferenceTasks(
  suppliedAt?: Date,
): Promise<number> {
  return transaction(async (db) => {
    const now = await operationTime(db, suppliedAt);
    await materializeInferenceDemand(now, db);
    return expireInferenceAttempts(db, now);
  });
}

export async function readInferenceTask(target: InferenceTarget) {
  return snapshot(async (db) => {
    const [task] = await db
      .select()
      .from(inferenceTasks)
      .where(and(taskKey(target), taskIsScheduled));
    if (!task) return null;
    const attempts = await db
      .select()
      .from(inferenceAttempts)
      .where(
        and(
          eq(inferenceAttempts.imageId, target.digest),
          eq(inferenceAttempts.modelVersionId, target.versionId),
        ),
      )
      .orderBy(asc(inferenceAttempts.attempt));
    return inferenceTaskSchema.parse({
      ...target,
      status: task.status,
      attempt: task.attempt,
      attemptsInCycle: task.attemptsInCycle,
      availableAt: task.availableAt.toISOString(),
      error: task.error,
      attempts: attempts.map((a) => ({
        attempt: a.attempt,
        workerId: a.workerId,
        sessionId: a.sessionId,
        status: a.status,
        failure: a.failure,
        startedAt: a.startedAt.toISOString(),
        deadlineAt: a.deadlineAt.toISOString(),
        leaseExpiresAt: a.leaseExpiresAt.toISOString(),
        finishedAt: a.finishedAt?.toISOString() ?? null,
      })),
    });
  });
}

export async function retryInferenceTask(
  target: InferenceTarget,
  db?: Executor,
): Promise<void> {
  await inTransaction(db, async (db) => {
    const task = await lockInferenceTask(target, db);
    if (task.status !== "failed") return;
    const at = await operationTime(db);
    const updated = await db
      .update(inferenceTasks)
      .set({
        status: "queued",
        attemptsInCycle: 0,
        availableAt: at,
        finishedAt: null,
        error: null,
      })
      .where(and(taskKey(target), isNotNull(runnableVersion(target.versionId))))
      .returning({ imageId: inferenceTasks.imageId });
    if (updated.length === 0) {
      throw new InferenceAttemptConflictError(
        "Model version cannot run inference",
      );
    }
  });
}

export async function invalidateActiveDishInference(
  digest: string,
  db: Executor,
): Promise<void> {
  const activeDishVersions = sql`(
    select mv.id
    from ${modelVersions} mv
    where mv.artifact->'inference'->>'area' = 'dish'
      and mv.retired_at is null
      and not exists (
        select 1
        from ${experimentObservationImages} eoi
        join ${experiments} e on e.id = eoi.experiment_id
        where eoi.image_id = ${digest}
          and e.archived_at is not null
          and e.pinned_version_id = mv.id
      )
  )`;
  // Workers lock the task before publishing. Take that lock before removing its result.
  // With no finite availability the task cannot be claimed. Its attempt counter still
  // fences delayed writes from this worker session when the next cycle starts.
  await db
    .update(inferenceTasks)
    .set({
      status: "queued",
      attemptsInCycle: 0,
      availableAt: sql`'infinity'::timestamptz`,
      finishedAt: null,
      error: null,
    })
    .where(
      and(
        eq(inferenceTasks.imageId, digest),
        sql`${inferenceTasks.modelVersionId} in ${activeDishVersions}`,
      ),
    );
  await db
    .delete(inferenceAttempts)
    .where(
      and(
        eq(inferenceAttempts.imageId, digest),
        sql`${inferenceAttempts.modelVersionId} in (select model_version_id from inference_tasks where image_id=${digest} and not ${taskIsScheduled})`,
      ),
    );
  await db
    .delete(inferenceOutcomes)
    .where(
      and(
        eq(inferenceOutcomes.imageId, digest),
        sql`${inferenceOutcomes.modelVersionId} in ${activeDishVersions}`,
      ),
    );
}
