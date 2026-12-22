import type { TrainingArtifactCompletion } from "../../domain/training/artifact";
import {
  TrainingArtifactInvalidError,
  TrainingRunConflictError,
} from "../../domain/training/errors";
import type { TrainingRun } from "../../domain/training/schema";
import type { AttemptOwner } from "../../domain/workers/schema";
import { blobExists, putImmutableBlob } from "../infra/blobs/store";
import {
  database,
  type Executor,
  operationTime,
  transaction,
} from "../infra/db/client";
import { documentDigest } from "../infra/digest";
import {
  artifactDigest,
  lockModelWeights,
  readModelVersion,
  registerModelVersion,
  trainedWeightsKey,
} from "../models/public";
import { readTrainingArtifactParts } from "./artifacts";
import { lockTrainingRunAndWorker, transitionTrainingRun } from "./runs";
import { requireOwnedRunningRun, requireTrainingRun } from "./runs-access";
import { readSnapshotTask } from "./snapshots";

function publicationId(
  runId: string,
  attempt: number,
  completion: TrainingArtifactCompletion,
) {
  return `version-${documentDigest({ runId, attempt, completion })}`;
}

async function completedPublication(
  run: TrainingRun,
  document: TrainingArtifactCompletion,
  owner: AttemptOwner,
  db: Executor,
): Promise<TrainingRun | null> {
  if (run.state.status !== "succeeded") return null;
  if (run.attempt !== owner.attempt)
    throw new TrainingRunConflictError("Training attempt was superseded");
  const version = await readModelVersion(run.state.modelVersionId, db);
  if (!version || version.id !== publicationId(run.id, owner.attempt, document))
    throw new TrainingRunConflictError(
      "Training already published different contents",
    );
  return run;
}

export async function completeTrainingRun(
  runId: string,
  document: TrainingArtifactCompletion,
  owner: AttemptOwner,
) {
  const db = await database();
  const current = await requireTrainingRun(runId, db);
  if (
    document.selectedEpoch !== null &&
    document.selectedEpoch > current.recipe.parameters.epochs
  )
    throw new TrainingArtifactInvalidError(
      "Selected epoch exceeds the planned training length",
    );
  const task = await readSnapshotTask(current.snapshotId, db);
  if (document.inference.area !== task.area)
    throw new TrainingArtifactInvalidError(
      "Inference area differs from the frozen snapshot",
    );
  const weightsKey = trainedWeightsKey(document.weights.digest);
  const completed = await completedPublication(current, document, owner, db);
  if (completed) {
    // Self-heal if a previous attempt crashed between DB commit and re-writing a swept blob.
    if (!(await blobExists(weightsKey))) {
      const weights = await readTrainingArtifactParts(
        runId,
        document.weights,
        owner,
      );
      await putImmutableBlob(weightsKey, weights);
    }
    return completed;
  }
  // Verify ownership before reading/uploading blobs without holding the lock;
  // the locked check below fences publication if revoked mid-upload.
  await requireOwnedRunningRun(current, owner, db);
  const weights = await readTrainingArtifactParts(
    runId,
    document.weights,
    owner,
  );
  const digest = artifactDigest(weights, document.inference);
  await putImmutableBlob(weightsKey, weights);
  const run = await transaction(async (db) => {
    const locked = await lockTrainingRunAndWorker(runId, db);
    const at = await operationTime(db);
    const completed = await completedPublication(locked, document, owner, db);
    if (completed) return completed;
    await requireOwnedRunningRun(locked, owner, db, at);
    await lockModelWeights(weightsKey, db);
    const version = await registerModelVersion(
      {
        retiredAt: null,
        id: publicationId(runId, owner.attempt, document),
        modelId: locked.modelId,
        classes: task.classes,
        createdAt: at.toISOString(),
        source: {
          kind: "training_run",
          trainingRunId: runId,
          trainingAttempt: owner.attempt,
          snapshotId: locked.snapshotId,
        },
        artifact: {
          kind: "ultralytics",
          digest,
          weights: document.weights,
          inference: document.inference,
          training: locked.recipe,
          validation: document.validation,
        },
      },
      db,
      {
        weightsKey,
        trainingRecordId: runId,
        selectedEpoch: document.selectedEpoch,
      },
    );
    return transitionTrainingRun(
      locked,
      { status: "succeeded", modelVersionId: version.id },
      at,
      db,
    );
  });
  // An older orphan with the same bytes may have been swept while we waited for the lock.
  if (!(await blobExists(weightsKey)))
    await putImmutableBlob(weightsKey, weights);
  return run;
}
