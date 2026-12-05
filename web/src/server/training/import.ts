import { eq } from "drizzle-orm";

import {
  TrainingArtifactInvalidError,
  TrainingRunConflictError,
} from "../../domain/training/errors";
import type {
  RecordImport,
  TrainingHistoryBatch,
} from "../../domain/training/history";
import { type Executor, operationTime, transaction } from "../infra/db/client";
import { modelVersions } from "../infra/db/schema";
import {
  legacyUploadDigest,
  lockCorpus,
  lockOfflineRecord,
  registerUploadedModel,
} from "../models/public";
import { saveTrainingEpochs } from "./epochs";

type VersionTarget = Extract<RecordImport["target"], { kind: "version" }>;

export async function importModelUpload(
  uploadId: string,
  history?: TrainingHistoryBatch,
) {
  const legacy = await legacyUploadDigest(uploadId);
  return transaction(async (db) => {
    const version = await registerUploadedModel(
      uploadId,
      legacy,
      history?.runId,
      await operationTime(db),
      db,
    );
    if (history) {
      await importTrainingRecord(
        {
          model: version.modelId,
          target: {
            kind: "version",
            versionId: version.id,
            runId: history.runId,
          },
          epochs: history.epochs,
        },
        db,
      );
    }
    return version;
  });
}

async function versionRecord(
  modelId: string,
  target: VersionTarget,
  db: Executor,
) {
  const [version] = await db
    .select()
    .from(modelVersions)
    .where(eq(modelVersions.id, target.versionId))
    .for("update");
  if (
    !version ||
    version.modelId !== modelId ||
    version.source.kind !== "import" ||
    !version.trainingRecordId ||
    !version.artifact
  )
    throw new TrainingArtifactInvalidError(
      "Choose an imported version of this model",
    );
  if (
    target.runId &&
    version.trainingRecordId &&
    target.runId !== version.trainingRecordId
  )
    throw new TrainingRunConflictError(
      "Version already belongs to another run",
    );
  const knownEpoch = version.selectedEpoch;
  if (
    knownEpoch !== null &&
    target.selectedEpoch !== undefined &&
    knownEpoch !== target.selectedEpoch
  )
    throw new TrainingRunConflictError(
      "Version already has a different selected epoch",
    );
  return {
    runId: version.trainingRecordId,
    inputs: {
      recipe: version.artifact.training,
      corpus: version.source.provenance.corpus,
    },
    output: {
      versionId: version.id,
      selectedEpoch: target.selectedEpoch ?? knownEpoch,
    },
  };
}

export async function importTrainingRecord(
  { model, target, epochs }: RecordImport,
  db: Executor,
) {
  await lockCorpus(model, db);
  const { runId, inputs, output } =
    target.kind === "version"
      ? await versionRecord(model, target, db)
      : { ...target, output: null };
  const at = await operationTime(db);
  const record = await lockOfflineRecord(model, runId, inputs, at, db);
  if (
    Math.max(output?.selectedEpoch ?? 0, ...epochs.map(({ epoch }) => epoch)) >
    record.recipe.parameters.epochs
  )
    throw new TrainingArtifactInvalidError(
      "Epoch exceeds the planned training length",
    );
  await saveTrainingEpochs(runId, null, epochs, at, db);
  if (output)
    await db
      .update(modelVersions)
      .set({ selectedEpoch: output.selectedEpoch })
      .where(eq(modelVersions.id, output.versionId));
  return { runId };
}
