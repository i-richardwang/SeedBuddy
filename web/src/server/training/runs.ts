import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, gt, inArray, not, or } from "drizzle-orm";

import {
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import type { TrainingOverrides } from "../../domain/training/parameters";
import {
  corpusTrainingProfile,
  resolveTrainingRecipe,
  type TrainingPresetId,
} from "../../domain/training/recipes";
import {
  ACTIVE_TRAINING_RUN_STATUSES,
  type TrainingEpochReport,
  type TrainingPhase,
  type TrainingRecipe,
  type TrainingRun,
  trainingRunId,
} from "../../domain/training/schema";
import type { AttemptOwner, WorkerIdentity } from "../../domain/workers/schema";
import { resolveTags } from "../corpus/public";
import {
  type Executor,
  operationTime,
  single,
  transaction,
} from "../infra/db/client";
import {
  inferenceAttempts,
  trainingAttempts,
  trainingJobs,
  trainingRecords,
} from "../infra/db/schema";
import { lockCorpus } from "../models/public";
import { leaseIsHeld, lockWorkerSession } from "../workers/public";
import { finishAttempt } from "./attempts";
import { latestTrainingEpoch, saveTrainingEpochs } from "./epochs";
import {
  jobFields,
  jobRecord,
  selectTrainingJob,
  toTrainingRun,
} from "./records";
import { ownershipConflict, requireTrainingRun } from "./runs-access";
import {
  createTrainingSnapshot,
  settleTrainingSnapshotDishAnalysis,
} from "./snapshots";
import { sentToWorker, validateTrainingTarget } from "./targets";

const MESSAGE_LIMIT = 2000;
const LEASE_MILLISECONDS = 5 * 60 * 1000;
const PHASE_PROGRESS: Record<TrainingPhase, number> = {
  preparing: 0,
  training: 0.05,
  validating: 0.9,
};
const TRAINING_PROGRESS_RANGE =
  PHASE_PROGRESS.validating - PHASE_PROGRESS.training;
const NEXT_PHASE: Record<TrainingPhase, TrainingPhase | null> = {
  preparing: "training",
  training: "validating",
  validating: null,
};

type Row = typeof trainingJobs.$inferSelect;

// Explicitly set every state column so transitions never leave stale fields behind.
function stateColumns(
  state: TrainingRun["state"],
): Pick<
  Row,
  | "status"
  | "workerId"
  | "sessionId"
  | "leaseExpiresAt"
  | "phase"
  | "progress"
  | "error"
  | "modelVersionId"
> {
  const cleared = {
    workerId: null,
    sessionId: null,
    leaseExpiresAt: null,
    phase: null,
    progress: null,
    error: null,
    modelVersionId: null,
  };
  switch (state.status) {
    case "paused":
    case "cancelled":
    case "queued":
      return { ...cleared, status: state.status };
    case "running":
      return {
        ...cleared,
        status: state.status,
        workerId: state.workerId,
        sessionId: state.sessionId,
        leaseExpiresAt: new Date(state.leaseExpiresAt),
        phase: state.phase,
        progress: state.progress,
      };
    case "succeeded":
      return {
        ...cleared,
        status: state.status,
        modelVersionId: state.modelVersionId,
      };
    case "failed":
      return { ...cleared, status: state.status, error: state.error };
  }
}

export async function transitionTrainingRun(
  runId: string,
  state: TrainingRun["state"],
  at: Date,
  db: Executor,
): Promise<TrainingRun> {
  const row = single(
    await db
      .update(trainingJobs)
      .set({
        ...stateColumns(state),
        ...(state.status === "cancelled" || state.status === "succeeded"
          ? { checkpoint: null }
          : {}),
      })
      .from(trainingRecords)
      .where(and(eq(trainingJobs.id, runId), jobRecord))
      .returning(jobFields),
    "training_jobs",
  );
  const run = toTrainingRun(row);
  if (state.status !== "running" && state.status !== "queued") {
    await finishAttempt(
      run,
      state.status,
      state.status === "failed" ? state.error : null,
      at,
      db,
    );
  }
  return run;
}

function ownedBy(owner: AttemptOwner, at: Date) {
  return and(
    eq(trainingJobs.status, "running"),
    eq(trainingJobs.workerId, owner.workerId),
    eq(trainingJobs.sessionId, owner.sessionId),
    eq(trainingJobs.attempt, owner.attempt),
    leaseIsHeld(trainingJobs, at),
  );
}

/** Conditional UPDATE that fences writes from expired or superseded owners. */
async function fencedUpdate(
  runId: string,
  owner: AttemptOwner,
  set: Partial<typeof trainingJobs.$inferInsert>,
  at: Date,
  db: Executor,
): Promise<TrainingRun> {
  const [row] = await db
    .update(trainingJobs)
    .set(set)
    .from(trainingRecords)
    .where(and(jobRecord, eq(trainingJobs.id, runId), ownedBy(owner, at)))
    .returning(jobFields);
  if (!row) {
    await requireTrainingRun(runId, db);
    throw ownershipConflict(runId, owner);
  }
  return toTrainingRun(row);
}

function leaseUntil(at: Date): Date {
  return new Date(at.getTime() + LEASE_MILLISECONDS);
}

export async function trainingLeaseIsHeld(
  runId: string,
  at: Date,
  db: Executor,
): Promise<boolean> {
  const [row] = await db
    .select({ held: leaseIsHeld(trainingJobs, at) })
    .from(trainingJobs)
    .where(eq(trainingJobs.id, runId));
  return row?.held === true;
}

export async function latestTrainingTime(
  modelId: string,
  db: Executor,
): Promise<Date | null> {
  const [latest] = await db
    .select({ at: trainingRecords.createdAt })
    .from(trainingJobs)
    .innerJoin(trainingRecords, eq(trainingJobs.id, trainingRecords.id))
    .where(eq(trainingJobs.modelId, modelId))
    .orderBy(desc(trainingRecords.createdAt))
    .limit(1);
  return latest?.at ?? null;
}

export async function activeTrainingRun(
  modelId: string,
  db: Executor,
): Promise<TrainingRun | null> {
  const [row] = await selectTrainingJob(db).where(
    and(
      eq(trainingJobs.modelId, modelId),
      inArray(trainingJobs.status, [...ACTIVE_TRAINING_RUN_STATUSES]),
    ),
  );
  return row ? toTrainingRun(row) : null;
}

export async function createTrainingRun(
  modelId: string,
  input: { tagIds?: string[]; targetWorkerId: string | null } & (
    | { recipe: TrainingRecipe }
    | { presetId: TrainingPresetId; overrides?: TrainingOverrides }
  ),
  user: string,
): Promise<TrainingRun> {
  const { tagIds, targetWorkerId } = input;
  await settleTrainingSnapshotDishAnalysis(modelId, tagIds);
  return transaction(async (db) => {
    await validateTrainingTarget(targetWorkerId, user, db);
    const model = await lockCorpus(modelId, db);
    const active = await activeTrainingRun(modelId, db);
    if (active) {
      throw new TrainingRunConflictError(
        `Training run ${active.id} is still active for ${modelId}`,
      );
    }
    const at = await operationTime(db);
    const tags = await resolveTags(modelId, tagIds ?? [], db);
    const snapshot = await createTrainingSnapshot(
      model,
      tags.map((tag) => tag.id),
      at,
      db,
    );
    const recipe =
      "recipe" in input
        ? input.recipe
        : resolveTrainingRecipe(
            input.presetId,
            input.overrides ?? {},
            corpusTrainingProfile(snapshot.images),
          );
    const scopeLabel = tags
      .map((tag) => tag.name)
      .sort()
      .join(", ");
    const runId = trainingRunId(randomUUID());
    await db.insert(trainingRecords).values({
      kind: "managed",
      trainMembershipKnown: true,
      id: runId,
      modelId: snapshot.modelId,
      createdAt: at,
      recipe,
      snapshotId: snapshot.id,
    });
    const row = single(
      await db
        .insert(trainingJobs)
        .values({
          id: runId,
          scopeLabel,
          presetId: "presetId" in input ? input.presetId : null,
          modelId: snapshot.modelId,
          attempt: 0,
          targetWorkerId,
          senderId: user,
          ...stateColumns({ status: "queued" }),
        })
        .returning(),
      "training_jobs",
    );
    return toTrainingRun({
      ...row,
      snapshotId: snapshot.id,
      createdAt: at,
      recipe,
    });
  });
}

/** Claims the oldest eligible run; idempotent for an active session, starts a new attempt after lease expiry. */
export async function claimTrainingRun(
  owner: WorkerIdentity,
  suppliedAt?: Date,
): Promise<TrainingRun | null> {
  return transaction(async (db) => {
    await lockWorkerSession(owner, db);
    const at = await operationTime(db, suppliedAt);
    const [inference] = await db
      .select({ attempt: inferenceAttempts.attempt })
      .from(inferenceAttempts)
      .where(
        and(
          eq(inferenceAttempts.workerId, owner.workerId),
          eq(inferenceAttempts.status, "running"),
          gt(inferenceAttempts.deadlineAt, at),
          leaseIsHeld(inferenceAttempts, at),
        ),
      )
      .limit(1);
    if (inference) return null;
    const [owned] = await selectTrainingJob(db).where(
      and(
        eq(trainingJobs.status, "running"),
        eq(trainingJobs.workerId, owner.workerId),
        eq(trainingJobs.sessionId, owner.sessionId),
        leaseIsHeld(trainingJobs, at),
      ),
    );
    if (owned) return toTrainingRun(owned);
    const [candidate] = await selectTrainingJob(db)
      .where(
        and(
          sentToWorker(owner.workerId),
          or(
            eq(trainingJobs.status, "queued"),
            and(
              eq(trainingJobs.status, "running"),
              not(leaseIsHeld(trainingJobs, at)),
            ),
          ),
        ),
      )
      .orderBy(asc(trainingRecords.createdAt), asc(trainingJobs.id))
      .limit(1)
      .for("update", { of: trainingJobs, skipLocked: true });
    if (!candidate) return null;
    if (candidate.status === "running")
      await finishAttempt(toTrainingRun(candidate), "expired", null, at, db);
    await db.insert(trainingAttempts).values({
      runId: candidate.id,
      attempt: candidate.attempt + 1,
      workerId: owner.workerId,
      startedAt: at,
    });
    const row = single(
      await db
        .update(trainingJobs)
        .set({
          attempt: candidate.attempt + 1,
          targetWorkerId: owner.workerId,
          lastProgressAt: at,
          ...stateColumns({
            status: "running",
            workerId: owner.workerId,
            sessionId: owner.sessionId,
            leaseExpiresAt: leaseUntil(at).toISOString(),
            phase: "preparing",
            progress: 0,
          }),
        })
        .where(eq(trainingJobs.id, candidate.id))
        .returning(),
      "training_jobs",
    );
    return toTrainingRun({
      ...row,
      snapshotId: candidate.snapshotId,
      createdAt: candidate.createdAt,
      recipe: candidate.recipe,
    });
  });
}

export async function lockTrainingRun(
  runId: string,
  db: Executor,
): Promise<TrainingRun> {
  const [row] = await selectTrainingJob(db)
    .where(eq(trainingJobs.id, runId))
    .for("update", { of: trainingJobs });
  if (!row)
    throw new TrainingRunNotFoundError(`Unknown training run: ${runId}`);
  return toTrainingRun(row);
}

export async function renewTrainingRun(
  runId: string,
  owner: AttemptOwner,
  suppliedAt?: Date,
): Promise<TrainingRun> {
  return transaction(async (db) => {
    const at = await operationTime(db, suppliedAt);
    return fencedUpdate(
      runId,
      owner,
      { leaseExpiresAt: leaseUntil(at) },
      at,
      db,
    );
  });
}

export async function enterTrainingPhase(
  runId: string,
  phase: TrainingPhase,
  owner: AttemptOwner,
  suppliedAt?: Date,
): Promise<TrainingRun> {
  return transaction(async (db) => {
    const current = await lockTrainingRun(runId, db);
    const at = await operationTime(db, suppliedAt);
    if (current.state.status !== "running")
      throw ownershipConflict(runId, owner);
    if (
      phase !== current.state.phase &&
      phase !== NEXT_PHASE[current.state.phase]
    ) {
      throw new TrainingRunConflictError(
        `Training run ${runId} cannot move from ${current.state.phase} to ${phase}`,
      );
    }

    return fencedUpdate(
      runId,
      owner,
      {
        ...stateColumns({
          status: "running",
          workerId: owner.workerId,
          sessionId: owner.sessionId,
          leaseExpiresAt: leaseUntil(at).toISOString(),
          phase,
          progress: Math.max(current.state.progress, PHASE_PROGRESS[phase]),
        }),
        ...(phase !== current.state.phase ? { lastProgressAt: at } : {}),
      },
      at,
      db,
    );
  });
}

/** Records an epoch idempotently; conflicting duplicate reports roll back. */
export async function recordTrainingEpoch(
  runId: string,
  report: TrainingEpochReport,
  owner: AttemptOwner,
  suppliedAt?: Date,
): Promise<TrainingRun> {
  return transaction(async (db) => {
    const current = await lockTrainingRun(runId, db);
    const at = await operationTime(db, suppliedAt);
    if (current.state.status !== "running")
      throw ownershipConflict(runId, owner);
    if (current.state.phase !== "training") {
      throw new TrainingRunConflictError(
        `Training run ${runId} cannot record epochs while ${current.state.phase}`,
      );
    }
    const total = current.recipe.parameters.epochs;
    if (report.epoch > total) {
      throw new TrainingRunConflictError(
        `Training run ${runId} has ${total} epochs, not ${report.epoch}`,
      );
    }
    const previous = await latestTrainingEpoch(runId, owner.attempt, db);
    const advanced = previous === null || report.epoch > previous;
    await saveTrainingEpochs(runId, current.attempt, [report], at, db);
    return fencedUpdate(
      runId,
      owner,
      {
        ...stateColumns({
          status: "running",
          workerId: owner.workerId,
          sessionId: owner.sessionId,
          leaseExpiresAt: leaseUntil(at).toISOString(),
          phase: "training",
          progress: Math.max(
            current.state.progress,
            PHASE_PROGRESS.training +
              TRAINING_PROGRESS_RANGE * (report.epoch / total),
          ),
        }),
        ...(advanced
          ? {
              lastProgressAt: at,
              checkpoint:
                current.checkpoint && report.epoch < current.checkpoint.epoch
                  ? current.checkpoint
                  : {
                      attempt: owner.attempt,
                      epoch: report.epoch,
                      workerId: owner.workerId,
                    },
            }
          : {}),
      },
      at,
      db,
    );
  });
}

export async function failTrainingRun(
  runId: string,
  error: string,
  owner: AttemptOwner,
): Promise<TrainingRun> {
  return transaction(async (db) => {
    const at = await operationTime(db);
    const run = await fencedUpdate(
      runId,
      owner,
      stateColumns({ status: "failed", error: error.slice(0, MESSAGE_LIMIT) }),
      at,
      db,
    );
    await finishAttempt(run, "failed", error.slice(0, MESSAGE_LIMIT), at, db);
    return run;
  });
}
