import { eq } from "drizzle-orm";

import type { TrainingRecordDetail } from "../../domain/training/read-model";
import { isTrainingRunResumable } from "../../domain/training/schema";
import { operationTime, single, snapshot } from "../infra/db/client";
import { models } from "../infra/db/schema";
import { toModel } from "../models/public";
import { listTrainingAttempts } from "../training/public";
import { listTrainingWorkerOverviews } from "./list-training-worker-overviews";
import { trainingRunProgress } from "./stamps";
import { readTrainingHistory } from "./training-history";

export async function trainingRecordDetail(
  modelId: string,
  runId: string,
  user: string,
  suppliedAt?: Date,
): Promise<TrainingRecordDetail | null> {
  return snapshot(async (db) => {
    const history = await readTrainingHistory({ runId, modelId }, db);
    if (!history) return null;
    const model = single(
      await db.select().from(models).where(eq(models.id, modelId)),
      "models",
    );
    const detail = {
      model: toModel(model),
      currentVersionId: model.currentVersionId,
      epochs: history.epochs,
      outputs: history.outputs,
      snapshotArea: history.snapshotArea,
    };
    if (history.kind === "offline")
      return { ...detail, kind: "offline", run: history.run };
    const { run } = history;
    const at = await operationTime(db, suppliedAt);
    const resumable = isTrainingRunResumable(run);
    return {
      ...detail,
      kind: "managed",
      ...(await trainingRunProgress(run, at, db)),
      run,
      senderId: history.senderId,
      senderName: history.senderName,
      scopeLabel: history.scopeLabel,
      presetId: history.presetId,
      attempts: await listTrainingAttempts(runId, db),
      workers: resumable ? await listTrainingWorkerOverviews(user, at, db) : [],
    };
  });
}
