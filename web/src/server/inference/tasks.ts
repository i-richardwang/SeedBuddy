import { and, asc, eq, gt, isNotNull, not, sql } from "drizzle-orm";

import type { InferenceTarget } from "../../domain/inference/assignments";
import { InferenceAttemptConflictError } from "../../domain/inference/errors";
import type { InferenceFailure } from "../../domain/inference/tasks";
import { inferenceTaskSchema } from "../../domain/inference/tasks";
import {
  database,
  type Executor,
  inTransaction,
  operationTime,
  snapshot,
  transaction,
} from "../infra/db/client";
import { inferenceAttempts, inferenceTasks } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { lockWorker, releaseSlot, slotIsHeld } from "../workers/public";
import { scanInferenceDemand } from "./demand";
import { readExpectedFraming } from "./outcomes";
import { INFERENCE_MAX_ATTEMPTS, retryDelaySeconds } from "./policy";
import { runnableVersion } from "./reading-sql";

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
/** The attempt still runs: a live session holds it and its deadline has not passed. */
export function attemptIsActive(at: Date) {
  const work = sql`jsonb_build_object('kind', 'inference', 'versionId', ${inferenceAttempts.modelVersionId}, 'digest', ${inferenceAttempts.imageId}, 'attempt', ${inferenceAttempts.attempt})`;
  return sql<boolean>`(${eq(inferenceAttempts.status, "running")} and ${slotIsHeld(inferenceAttempts, work, at)} and ${gt(inferenceAttempts.deadlineAt, at)})`;
}
export async function lockInferenceTask(
  target: InferenceTarget,
  db: Executor,
): Promise<Task> {
  const [task] = await db
    .select()
    .from(inferenceTasks)
    .where(taskKey(target))
    .for("update");
  if (!task)
    throw new InferenceAttemptConflictError("Inference task does not exist");
  return task;
}

/** A task as if it had just been asked for: no attempt so far counts as a try or as its failure. */
function startedOver(at: Date) {
  return {
    status: "queued",
    attemptsInCycle: 0,
    availableAt: at,
    finishedAt: null,
    error: null,
  } as const;
}

/**
 * Queues the task anew after an attempt that read a framing the image no longer has. However that
 * attempt ended, it says nothing about the current one. The caller holds the task lock.
 */
export async function restartInferenceTask(
  target: InferenceTarget,
  at: Date,
  db: Executor,
): Promise<void> {
  await db.update(inferenceTasks).set(startedOver(at)).where(taskKey(target));
  inferenceDemandChanged(db);
}

/** Ends a running attempt as failed. The caller holds the worker session and task locks. */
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
  await releaseSlot(
    attempt,
    { kind: "inference", ...target, attempt: attempt.attempt },
    db,
  );
  if (attempt.framingDigest !== (await readExpectedFraming(target, db))) {
    await restartInferenceTask(target, at, db);
    return;
  }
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

const EXPIRY = {
  timeout: "Inference execution exceeded its deadline",
  lease_expired: "Worker stopped sending heartbeats",
  session_replaced: "Worker session ended",
} as const;

/** Rechecks the attempt under its locks, since it may have finished after it was listed. */
async function expireInferenceAttempt(
  { imageId, modelVersionId, attempt: number, workerId }: Attempt,
  suppliedAt?: Date,
): Promise<boolean> {
  const target = { digest: imageId, versionId: modelVersionId };
  return transaction(async (db) => {
    const session = await lockWorker(workerId, db);
    const [task] = await db
      .select()
      .from(inferenceTasks)
      .where(taskKey(target))
      .for("update");
    const at = await operationTime(db, suppliedAt);
    const [attempt] = await db
      .select()
      .from(inferenceAttempts)
      .where(
        and(
          attemptKey(target, number),
          eq(inferenceAttempts.status, "running"),
          not(attemptIsActive(at)),
        ),
      );
    if (!task || !attempt) return false;
    const code =
      attempt.deadlineAt <= at
        ? "timeout"
        : session?.sessionId === attempt.sessionId
          ? "lease_expired"
          : "session_replaced";
    await finishFailedAttempt(
      task,
      attempt,
      { code, message: EXPIRY[code] },
      at,
      db,
    );
    return true;
  });
}

/** Takes tasks back from attempts that no longer run, so they can be claimed again. */
export async function expireLapsedInferenceAttempts(
  suppliedAt?: Date,
): Promise<number> {
  const db = await database();
  const at = await operationTime(db, suppliedAt);
  const lapsed = await db
    .select()
    .from(inferenceAttempts)
    .where(
      and(eq(inferenceAttempts.status, "running"), not(attemptIsActive(at))),
    );
  // One transaction each: a transaction locks a single worker session.
  let expired = 0;
  for (const attempt of lapsed)
    if (await expireInferenceAttempt(attempt, suppliedAt)) expired += 1;
  return expired;
}

export async function maintainInferenceTasks(
  suppliedAt?: Date,
): Promise<number> {
  await scanInferenceDemand(suppliedAt);
  return expireLapsedInferenceAttempts(suppliedAt);
}

export async function readInferenceTask(target: InferenceTarget) {
  return snapshot(async (db) => {
    const [task] = await db
      .select()
      .from(inferenceTasks)
      .where(taskKey(target));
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
      .set(startedOver(at))
      .where(and(taskKey(target), isNotNull(runnableVersion(target.versionId))))
      .returning({ imageId: inferenceTasks.imageId });
    if (updated.length === 0) {
      throw new InferenceAttemptConflictError(
        "Model version cannot run inference",
      );
    }
  });
}
