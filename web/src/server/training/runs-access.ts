import { eq, sql } from "drizzle-orm";

import {
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import type { TrainingRun } from "../../domain/training/schema";
import type { AttemptOwner } from "../../domain/workers/schema";
import { type Executor, operationTime } from "../infra/db/client";
import { trainingJobs } from "../infra/db/schema";
import { slotIsHeld } from "../workers/public";
import { selectTrainingJob, toTrainingRun } from "./records";

type RunningTrainingRun = TrainingRun & {
  state: Extract<TrainingRun["state"], { status: "running" }>;
};

export function ownershipConflict(runId: string, owner: AttemptOwner) {
  return new TrainingRunConflictError(
    `Training run ${runId} is not owned by ${owner.workerId}/${owner.sessionId}`,
  );
}

export async function readTrainingRun(
  runId: string,
  db: Executor,
): Promise<TrainingRun | null> {
  const [row] = await selectTrainingJob(db).where(eq(trainingJobs.id, runId));
  return row ? toTrainingRun(row) : null;
}

export async function requireTrainingRun(
  runId: string,
  db: Executor,
): Promise<TrainingRun> {
  const run = await readTrainingRun(runId, db);
  if (!run)
    throw new TrainingRunNotFoundError(`Unknown training run: ${runId}`);
  return run;
}

/** The run still occupies its worker's live session. */
export function runIsHeld(at: Date) {
  const work = sql`jsonb_build_object('kind', 'training', 'runId', ${trainingJobs.id}, 'attempt', ${trainingJobs.attempt})`;
  return sql<boolean>`(${eq(trainingJobs.status, "running")} and ${slotIsHeld(trainingJobs, work, at)})`;
}

export async function trainingRunIsHeld(
  runId: string,
  at: Date,
  db: Executor,
): Promise<boolean> {
  const [row] = await db
    .select({ held: runIsHeld(at) })
    .from(trainingJobs)
    .where(eq(trainingJobs.id, runId));
  return row?.held === true;
}

export async function requireOwnedRunningRun(
  run: TrainingRun,
  owner: AttemptOwner,
  db: Executor,
  suppliedAt?: Date,
): Promise<RunningTrainingRun> {
  const at = await operationTime(db, suppliedAt);
  if (
    run.state.status !== "running" ||
    run.state.workerId !== owner.workerId ||
    run.state.sessionId !== owner.sessionId ||
    run.attempt !== owner.attempt ||
    !(await trainingRunIsHeld(run.id, at, db))
  ) {
    throw ownershipConflict(run.id, owner);
  }
  return { ...run, state: run.state };
}
