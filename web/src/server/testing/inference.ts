import type { DetectionResult } from "../../domain/detection/schema";
import type { InferenceTarget } from "../../domain/inference/assignments";
import type { Worker } from "../../domain/workers/schema";
import {
  readExpectedFraming,
  storeInferenceOutcome,
  validateOutcome,
} from "../inference/outcomes";
import { operationTime, transaction } from "../infra/db/client";
import { inferenceTasks } from "../infra/db/schema";

export async function seedDetectionResult(
  target: InferenceTarget,
  result: DetectionResult,
  worker: Pick<Worker, "runtime">,
): Promise<DetectionResult> {
  return transaction(async (db) => {
    const at = await operationTime(db);
    await validateOutcome(target, result, worker, db);
    const framing = await readExpectedFraming(target, db);
    if (!framing) throw new Error("The dish framing is not ready");
    await storeInferenceOutcome(target, result, framing, at, db);
    await db
      .insert(inferenceTasks)
      .values({
        imageId: target.digest,
        modelVersionId: target.versionId,
        status: "succeeded",
        createdAt: at,
        availableAt: at,
        finishedAt: at,
      })
      .onConflictDoUpdate({
        target: [inferenceTasks.imageId, inferenceTasks.modelVersionId],
        set: { status: "succeeded", finishedAt: at, error: null },
      });
    return result;
  });
}

export async function seedInferenceTaskFailure(
  target: InferenceTarget,
  error: string,
): Promise<void> {
  await transaction(async (db) => {
    const at = await operationTime(db);
    await db.insert(inferenceTasks).values({
      imageId: target.digest,
      modelVersionId: target.versionId,
      status: "failed",
      createdAt: at,
      availableAt: at,
      finishedAt: at,
      error,
    });
  });
}
