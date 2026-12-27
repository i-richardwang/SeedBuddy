import { eq } from "drizzle-orm";

import {
  TrainingControlForbiddenError,
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import {
  isTrainingRunResumable,
  type TrainingControl,
  type TrainingRun,
} from "../../domain/training/schema";
import { isAdministrator } from "../auth/public";
import { operationTime, transaction } from "../infra/db/client";
import { refusingUnique } from "../infra/db/errors";
import { trainingJobs } from "../infra/db/schema";
import { lockCorpus } from "../models/public";
import {
  activeTrainingRun,
  lockTrainingRunAndWorker,
  transitionTrainingRun,
} from "./runs";
import { validateTrainingTarget } from "./targets";

/** Control and worker writes serialize on the run, and stopping it empties the slot, so the worker's next heartbeat aborts the work. */
export async function controlTrainingRun(
  modelId: string,
  runId: string,
  expectedAttempt: number,
  control: TrainingControl,
  user: string,
): Promise<TrainingRun> {
  return transaction(async (db) => {
    // Serialize resume with run creation on the model lock (models -> workers -> training_jobs).
    if (control.action === "resume") await lockCorpus(modelId, db);
    const run = await lockTrainingRunAndWorker(runId, db);
    const at = await operationTime(db);
    if (run.modelId !== modelId)
      throw new TrainingRunNotFoundError(`Training run not found: ${runId}`);
    if (control.action !== "resume") {
      const [job] = await db
        .select({ senderId: trainingJobs.senderId })
        .from(trainingJobs)
        .where(eq(trainingJobs.id, runId));
      if (
        job!.senderId !== null &&
        job!.senderId !== user &&
        !(await isAdministrator(user, db))
      )
        throw new TrainingControlForbiddenError(
          "Only the sender or an administrator can pause or cancel this run",
        );
    }
    if (run.attempt !== expectedAttempt)
      throw new TrainingRunConflictError(
        "Training changed; refresh before controlling it",
      );
    const status = run.state.status;
    if (control.action === "resume") {
      if (!isTrainingRunResumable(run))
        throw new TrainingRunConflictError(
          "Only paused or failed training can resume",
        );
      const localWorker = run.checkpoint?.workerId ?? run.targetWorkerId;
      if (
        !control.restart &&
        localWorker &&
        control.targetWorkerId &&
        control.targetWorkerId !== localWorker
      )
        throw new TrainingRunConflictError(
          "Resume requires the original worker; restart training to use another worker",
        );
      const active = await activeTrainingRun(run.modelId, db);
      if (active)
        throw new TrainingRunConflictError(
          `Training run ${active.id} is still active for ${run.modelId}`,
        );
      const targetWorkerId = control.restart
        ? control.targetWorkerId
        : (localWorker ?? control.targetWorkerId);
      await validateTrainingTarget(targetWorkerId, user, db);
      await db
        .update(trainingJobs)
        .set({
          targetWorkerId,
          senderId: user,
          ...(control.restart ? { checkpoint: null } : {}),
          lastProgressAt: null,
        })
        .where(eq(trainingJobs.id, runId));
      return refusingUnique(
        "training_jobs_one_active_per_model",
        () =>
          new TrainingRunConflictError(
            `Another training run is already active for ${run.modelId}`,
          ),
        () => transitionTrainingRun(run, { status: "queued" }, at, db),
      );
    }
    const next = control.action === "pause" ? "paused" : "cancelled";
    if (status === next) return run;
    if (
      status === "succeeded" ||
      status === "cancelled" ||
      (next === "paused" && status === "failed")
    ) {
      throw new TrainingRunConflictError(
        `Cannot ${control.action} ${status} training`,
      );
    }
    return transitionTrainingRun(run, { status: next }, at, db);
  });
}
