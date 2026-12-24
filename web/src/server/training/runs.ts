import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, inArray, or } from "drizzle-orm";

import type { StartTrainingRun } from "../../domain/training/commands";
import {
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import {
  corpusTrainingProfile,
  DEFAULT_TRAINING_PRESET_ID,
  resolveTrainingRecipe,
} from "../../domain/training/recipes";
import {
  ACTIVE_TRAINING_RUN_STATUSES,
  type TrainingEpochReport,
  type TrainingPhase,
  type TrainingRun,
  trainingRunId,
} from "../../domain/training/schema";
import type { AttemptOwner, WorkerIdentity } from "../../domain/workers/schema";
import {
  listReviewedRecords,
  reconcileModelCorpus,
  resolveTags,
} from "../corpus/public";
import { ensureImageDishAnalyzed } from "../images/public";
import {
  type Executor,
  operationTime,
  single,
  transaction,
} from "../infra/db/client";
import { lockUnitRows } from "../infra/db/locks";
import {
  trainingAttempts,
  trainingJobs,
  trainingRecords,
} from "../infra/db/schema";
import { lockCorpus } from "../models/public";
import {
  claimSlot,
  lockWorker,
  lockWorkerSession,
  releaseSlot,
} from "../workers/public";
import { finishAttempt } from "./attempts";
import { latestTrainingEpoch, saveTrainingEpochs } from "./epochs";
import {
  jobFields,
  jobRecord,
  selectTrainingJob,
  toTrainingRun,
} from "./records";
import {
  ownershipConflict,
  readTrainingRun,
  requireOwnedRunningRun,
  requireTrainingRun,
  runIsHeld,
} from "./runs-access";
import { awaitingDishAnalysis, createTrainingSnapshot } from "./snapshots";
import { sentToWorker, validateTrainingTarget } from "./targets";

const MESSAGE_LIMIT = 2000;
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
  | "phase"
  | "progress"
  | "error"
  | "modelVersionId"
> {
  const cleared = {
    workerId: null,
    sessionId: null,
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

/** Moves a locked run to another state. A run that stops running frees its worker's slot. */
export async function transitionTrainingRun(
  current: TrainingRun,
  state: Exclude<TrainingRun["state"], { status: "running" }>,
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
      .where(and(eq(trainingJobs.id, current.id), jobRecord))
      .returning(jobFields),
    "training_jobs",
  );
  const run = toTrainingRun(row);
  if (current.state.status === "running")
    await releaseSlot(
      current.state,
      { kind: "training", runId: current.id, attempt: current.attempt },
      db,
    );
  if (state.status !== "queued") {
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
    eq(trainingJobs.workerId, owner.workerId),
    eq(trainingJobs.sessionId, owner.sessionId),
    eq(trainingJobs.attempt, owner.attempt),
    runIsHeld(at),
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

/** Freezing starts over when the samples it finds are not ready. Each time brings what joined meanwhile. */
const FREEZE_ATTEMPTS = 3;

/**
 * Starts a run on the samples as they stand under the model's lock: the photographs of its sources
 * have joined, every dish is on one side, and somebody has looked for the dish in each. Looking
 * takes long, so it happens between attempts, while others can work on the model.
 */
export async function createTrainingRun(
  modelId: string,
  request: Omit<StartTrainingRun, "model">,
  user: string,
): Promise<TrainingRun> {
  const examined = new Set<string>();
  for (let attempt = 0; attempt < FREEZE_ATTEMPTS; attempt++) {
    const { run, unready } = await freezeRun(modelId, request, user, examined);
    if (run) return run;
    for (const digest of unready) {
      await ensureImageDishAnalyzed(digest);
      // One whose dish cannot be found trains in full.
      examined.add(digest);
    }
  }
  throw new TrainingRunConflictError(
    `Samples of ${modelId} kept changing while they were prepared; start the run again`,
  );
}

function freezeRun(
  modelId: string,
  request: Omit<StartTrainingRun, "model">,
  user: string,
  examined: ReadonlySet<string>,
): Promise<
  { run: TrainingRun; unready?: never } | { run?: never; unready: string[] }
> {
  const { tagIds, targetWorkerId, overrides = {} } = request;
  const preset = request.preset ?? DEFAULT_TRAINING_PRESET_ID;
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
    // From here until the snapshot is in, no two dishes turn out to be one.
    await lockUnitRows(db);
    await reconcileModelCorpus(modelId, db);
    const samples = await listReviewedRecords(
      modelId,
      db,
      tags.map((tag) => tag.id),
    );
    // Confirming a photograph does not wait for the model, so what this read finds is what is
    // checked and frozen.
    const unready = awaitingDishAnalysis(model, samples).filter(
      (digest) => !examined.has(digest),
    );
    if (unready.length) return { unready };
    const snapshot = await createTrainingSnapshot(model, samples, at, db);
    const recipe =
      request.recipe ??
      resolveTrainingRecipe(
        preset,
        overrides,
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
          presetId: request.recipe ? null : preset,
          modelId: snapshot.modelId,
          attempt: 0,
          targetWorkerId,
          senderId: user,
          ...stateColumns({ status: "queued" }),
        })
        .returning(),
      "training_jobs",
    );
    return {
      run: toTrainingRun({
        ...row,
        snapshotId: snapshot.id,
        createdAt: at,
        recipe,
      }),
    };
  });
}

/** Gives the worker its current run again, or fills its empty slot with the oldest eligible run. */
export async function claimTrainingRun(
  owner: WorkerIdentity,
  suppliedAt?: Date,
): Promise<TrainingRun | null> {
  return transaction(async (db) => {
    const { slot } = await lockWorkerSession(owner, db);
    const at = await operationTime(db, suppliedAt);
    if (slot?.kind === "inference") return null;
    if (slot) {
      const [held] = await selectTrainingJob(db).where(
        and(
          eq(trainingJobs.id, slot.runId),
          ownedBy({ ...owner, attempt: slot.attempt }, at),
        ),
      );
      if (held) return toTrainingRun(held);
      await releaseSlot(owner, slot, db);
    }
    // The slot is empty, so any run still marked as running on this worker has lost its session.
    const [candidate] = await selectTrainingJob(db)
      .where(
        and(
          sentToWorker(owner.workerId),
          or(
            eq(trainingJobs.status, "queued"),
            and(
              eq(trainingJobs.status, "running"),
              eq(trainingJobs.workerId, owner.workerId),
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
            phase: "preparing",
            progress: 0,
          }),
        })
        .where(eq(trainingJobs.id, candidate.id))
        .returning(),
      "training_jobs",
    );
    await claimSlot(
      owner,
      { kind: "training", runId: row.id, attempt: row.attempt },
      at,
      db,
    );
    return toTrainingRun({
      ...row,
      snapshotId: candidate.snapshotId,
      createdAt: candidate.createdAt,
      recipe: candidate.recipe,
    });
  });
}

async function lockTrainingRun(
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

/**
 * Locks a run that may stop running, after the worker session holding it (see `lockWorker`). The
 * holder is read before either lock, so a run claimed again in between is refused.
 */
export async function lockTrainingRunAndWorker(
  runId: string,
  db: Executor,
): Promise<TrainingRun> {
  const seen = await readTrainingRun(runId, db);
  if (seen?.state.status === "running")
    await lockWorker(seen.state.workerId, db);
  const run = await lockTrainingRun(runId, db);
  if (run.attempt !== seen?.attempt)
    throw new TrainingRunConflictError(
      "Training changed; refresh before controlling it",
    );
  return run;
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
    const run = await lockTrainingRunAndWorker(runId, db);
    const at = await operationTime(db);
    await requireOwnedRunningRun(run, owner, db, at);
    return transitionTrainingRun(
      run,
      { status: "failed", error: error.slice(0, MESSAGE_LIMIT) },
      at,
      db,
    );
  });
}
