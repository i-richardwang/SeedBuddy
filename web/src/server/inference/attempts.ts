import { and, asc, eq, gt, isNotNull, lte, not, sql } from "drizzle-orm";
import type { z } from "zod";

import type { DetectionResult } from "../../domain/detection/schema";
import { FULL_FRAMING, framingDigest } from "../../domain/images/coverage";
import type { InferenceTarget } from "../../domain/inference/assignments";
import {
  inferenceAssignmentSchema,
  inferenceModelManifest,
} from "../../domain/inference/assignments";
import { InferenceAttemptConflictError } from "../../domain/inference/errors";
import type { InferenceFailure } from "../../domain/inference/tasks";
import type { ModelArea } from "../../domain/models/area";
import type {
  ActiveWork,
  AttemptOwner,
  WorkerIdentity,
} from "../../domain/workers/schema";
import { canonicalJson } from "../../lib/json/canonical";
import {
  expectedFraming,
  requireStoredImage,
  resolveDishCoverage,
} from "../images/public";
import {
  type Executor,
  operationTime,
  single,
  transaction,
} from "../infra/db/client";
import {
  inferenceAttempts,
  inferenceTasks,
  modelVersions,
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { documentDigest } from "../infra/digest";
import { toModelVersion } from "../models/public";
import { claimSlot, lockWorkerSession, releaseSlot } from "../workers/public";
import { refreshInferenceDemand } from "./demand";
import {
  readExpectedFraming,
  storeInferenceOutcome,
  validateOutcome,
} from "./outcomes";
import {
  INFERENCE_WORKER_COOLDOWN_SECONDS,
  inferenceBudgetSeconds,
} from "./policy";
import { hasFreshOutcome, taskIsCurrent, versionCanInfer } from "./reading-sql";
import {
  type Attempt,
  attemptIsActive,
  attemptKey,
  expireLapsedInferenceAttempts,
  finishFailedAttempt,
  lockInferenceTask,
  restartInferenceTask,
  type Task,
  taskKey,
} from "./tasks";

/** Reads the framing once, so the coverage a worker gets and the key its result carries agree. */
async function claimFraming(
  db: Executor,
  task: Task,
  area: ModelArea,
): Promise<Pick<Attempt, "coverage" | "framingDigest"> | null> {
  if (area !== "dish") return { coverage: null, framingDigest: FULL_FRAMING };
  const { coverage, fallback } = resolveDishCoverage(
    await requireStoredImage(task.imageId, db),
  );
  if (fallback === "pending" || fallback === "obsolete") return null;
  if (fallback)
    console.info(
      `${JSON.stringify({
        event: "inference-task.full-image-coverage",
        imageId: task.imageId,
        modelVersionId: task.modelVersionId,
        reason: fallback,
      })}\n`,
    );
  return { coverage, framingDigest: framingDigest(coverage) };
}

function assignment(
  row: typeof modelVersions.$inferSelect,
  attempt: Attempt,
  at: Date,
) {
  const version = toModelVersion(row);
  return inferenceAssignmentSchema.parse({
    manifest: inferenceModelManifest(version),
    image: attempt.imageId,
    coverage: attempt.coverage,
    attempt: attempt.attempt,
    deadlineAt: attempt.deadlineAt.toISOString(),
    serverTime: at.toISOString(),
  });
}

type InferenceWork = Extract<ActiveWork, { kind: "inference" }>;

/** The assignment behind an inference slot, null once it expired; undefined when its task was deleted. */
async function heldAssignment(
  work: InferenceWork,
  at: Date,
  db: Executor,
): Promise<z.infer<typeof inferenceAssignmentSchema> | null | undefined> {
  const [row] = await db
    .select({
      version: modelVersions,
      attempt: inferenceAttempts,
      active: attemptIsActive(at),
    })
    .from(inferenceAttempts)
    .innerJoin(
      modelVersions,
      eq(modelVersions.id, inferenceAttempts.modelVersionId),
    )
    .where(attemptKey(work, work.attempt));
  if (!row) return undefined;
  return row.active ? assignment(row.version, row.attempt, at) : null;
}

/** Gives the worker its current assignment again, or fills its empty slot with the next task. */
export async function claimInferenceTask(
  owner: WorkerIdentity,
  suppliedAt?: Date,
) {
  // Each expiry locks the worker it takes the task from, so this runs before the claim's own lock.
  await expireLapsedInferenceAttempts(suppliedAt);
  let claimed = await claimQueuedTask(owner, suppliedAt);
  // Idle workers ask every few seconds, so the scan for new demand waits until the queue is empty.
  if (claimed === undefined && (await refreshInferenceDemand(suppliedAt)))
    claimed = await claimQueuedTask(owner, suppliedAt);
  return claimed ?? null;
}

/** Undefined when nothing is queued; null when the worker may not take a task now. */
async function claimQueuedTask(owner: WorkerIdentity, suppliedAt?: Date) {
  return transaction(async (db) => {
    const { slot } = await lockWorkerSession(owner, db);
    const at = await operationTime(db, suppliedAt);
    if (slot?.kind === "training") return null;
    if (slot) {
      const held = await heldAssignment(slot, at, db);
      if (held !== undefined) return held;
      await releaseSlot(owner, slot, db);
      // Whatever asked for the deleted task may ask again.
      inferenceDemandChanged(db);
    }
    const [cooling] = await db
      .select({ attempt: inferenceAttempts.attempt })
      .from(inferenceAttempts)
      .where(
        and(
          eq(inferenceAttempts.workerId, owner.workerId),
          eq(inferenceAttempts.status, "failed"),
          gt(
            inferenceAttempts.finishedAt,
            new Date(at.getTime() - INFERENCE_WORKER_COOLDOWN_SECONDS * 1000),
          ),
          // Clean shutdown/replacement and stale-framing failures do not cool the worker.
          sql`(${inferenceAttempts.failure}->>'code' is null or ${inferenceAttempts.failure}->>'code' not in ('interrupted', 'session_replaced'))`,
          eq(
            inferenceAttempts.framingDigest,
            expectedFraming(
              inferenceAttempts.imageId,
              inferenceAttempts.modelVersionId,
            ),
          ),
        ),
      )
      .limit(1);
    if (cooling) return null;
    const [candidate] = await db
      .select({
        task: inferenceTasks,
        version: modelVersions,
        current: taskIsCurrent(),
      })
      .from(inferenceTasks)
      .innerJoin(
        modelVersions,
        eq(modelVersions.id, inferenceTasks.modelVersionId),
      )
      .where(
        and(
          eq(inferenceTasks.status, "queued"),
          lte(inferenceTasks.availableAt, at),
          versionCanInfer(),
          isNotNull(
            expectedFraming(
              inferenceTasks.imageId,
              inferenceTasks.modelVersionId,
            ),
          ),
          not(
            hasFreshOutcome(
              inferenceTasks.imageId,
              inferenceTasks.modelVersionId,
            ),
          ),
        ),
      )
      .orderBy(
        asc(inferenceTasks.availableAt),
        asc(inferenceTasks.modelVersionId),
        asc(inferenceTasks.imageId),
      )
      .limit(1)
      .for("update", { of: inferenceTasks, skipLocked: true });
    if (!candidate) return undefined;

    const { task } = candidate;
    const framing = await claimFraming(
      db,
      task,
      candidate.version.artifact!.inference.area,
    );
    if (!framing) return undefined;
    const deadlineAt = new Date(
      at.getTime() + inferenceBudgetSeconds(candidate.version.artifact!) * 1000,
    );
    const attempt: typeof inferenceAttempts.$inferInsert = {
      imageId: task.imageId,
      modelVersionId: task.modelVersionId,
      attempt: task.attempt + 1,
      workerId: owner.workerId,
      sessionId: owner.sessionId,
      ...framing,
      startedAt: at,
      deadlineAt,
      status: "running",
    };
    const stored = single(
      await db.insert(inferenceAttempts).values(attempt).returning(),
      "inference_attempts",
    );
    single(
      await db
        .update(inferenceTasks)
        .set({
          status: "running",
          attempt: attempt.attempt,
          // Attempts under an older framing leave the new one its full budget.
          attemptsInCycle: (candidate.current ? task.attemptsInCycle : 0) + 1,
          error: null,
        })
        .where(
          taskKey({ digest: task.imageId, versionId: task.modelVersionId }),
        )
        .returning({ imageId: inferenceTasks.imageId }),
      "inference_tasks",
    );
    await claimSlot(
      owner,
      {
        kind: "inference",
        versionId: task.modelVersionId,
        digest: task.imageId,
        attempt: attempt.attempt,
      },
      at,
      db,
    );
    return assignment(candidate.version, stored, at);
  });
}

/** Locks everything ending an attempt changes, then reads whether the attempt still runs. */
async function lockOwnedAttempt(
  db: Executor,
  target: InferenceTarget,
  owner: AttemptOwner,
  suppliedAt?: Date,
) {
  const worker = await lockWorkerSession(owner, db);
  const task = await lockInferenceTask(target, db);
  const at = await operationTime(db, suppliedAt);
  const [row] = await db
    .select({ attempt: inferenceAttempts, active: attemptIsActive(at) })
    .from(inferenceAttempts)
    .where(
      and(
        attemptKey(target, owner.attempt),
        eq(inferenceAttempts.workerId, owner.workerId),
        eq(inferenceAttempts.sessionId, owner.sessionId),
      ),
    );
  if (!row)
    throw new InferenceAttemptConflictError(
      "This execution does not own the inference attempt",
    );
  return { ...row, worker, task, at };
}

const expiredAttempt = () =>
  new InferenceAttemptConflictError(
    "Inference execution is expired or superseded",
  );

/**
 * Idempotent on receipt replay after the session lapses; fences stale uncommitted writes. When the
 * framing changed while the worker ran, the attempt still succeeds but its result is dropped
 * and the task waits for another one.
 */
export async function completeInferenceTask(
  target: InferenceTarget,
  result: DetectionResult,
  owner: AttemptOwner,
  suppliedAt?: Date,
): Promise<void> {
  await transaction(async (db) => {
    const { worker, attempt, at, active } = await lockOwnedAttempt(
      db,
      target,
      owner,
      suppliedAt,
    );
    const digest = documentDigest(result);
    if (attempt.status === "succeeded" && attempt.resultDigest === digest)
      return;
    if (!active) throw expiredAttempt();
    await validateOutcome(target, result, worker, db);
    const expected = await readExpectedFraming(target, db);
    const current = attempt.framingDigest === expected;
    if (current) await storeInferenceOutcome(target, result, expected, at, db);
    await db
      .update(inferenceAttempts)
      .set({ status: "succeeded", finishedAt: at, resultDigest: digest })
      .where(attemptKey(target, attempt.attempt));
    await releaseSlot(
      owner,
      { kind: "inference", ...target, attempt: attempt.attempt },
      db,
    );
    if (current)
      await db
        .update(inferenceTasks)
        .set({ status: "succeeded", finishedAt: at, error: null })
        .where(taskKey(target));
    else await restartInferenceTask(target, at, db);
  });
}

export async function failInferenceTask(
  target: InferenceTarget,
  failure: InferenceFailure,
  owner: AttemptOwner,
  suppliedAt?: Date,
): Promise<void> {
  await transaction(async (db) => {
    const { task, attempt, at, active } = await lockOwnedAttempt(
      db,
      target,
      owner,
      suppliedAt,
    );
    if (
      attempt.status === "failed" &&
      canonicalJson(attempt.failure) === canonicalJson(failure)
    )
      return;
    if (!active) throw expiredAttempt();
    await finishFailedAttempt(task, attempt, failure, at, db);
  });
}
