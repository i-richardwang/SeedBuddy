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
import { contentDigest } from "../infra/digest";
import {
  legacyUploadDigest,
  lockCorpus,
  openUploadRegistration,
  recordSelectedEpoch,
  registerUploadedModel,
} from "../models/public";
import { saveTrainingEpochs } from "./epochs";
import { lockOfflineRecord } from "./offline-record";

type VersionTarget = Extract<RecordImport["target"], { kind: "version" }>;

/** Registers uploaded weights and their offline training record in the same transaction. */
export async function importModelUpload(
  uploadId: string,
  history?: TrainingHistoryBatch,
) {
  const legacy = await legacyUploadDigest(uploadId);
  return transaction(async (db) => {
    const at = await operationTime(db);
    const opened = await openUploadRegistration(uploadId, legacy, at, db);
    const version =
      opened.registered ??
      (await registerDraft(opened.draft, history?.runId, at, db));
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

async function registerDraft(
  draft: Parameters<typeof registerUploadedModel>[0],
  runId: string | undefined,
  at: Date,
  db: Executor,
) {
  const record = await lockOfflineRecord(
    draft.modelId,
    runId ?? `train-${contentDigest(draft.versionId)}`,
    {
      recipe: draft.bundle.training,
      corpus: draft.bundle.provenance.corpus,
    },
    at,
    db,
  );
  return registerUploadedModel(draft, record.id, at, db);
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
  if (target.runId && target.runId !== version.trainingRecordId)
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
    await recordSelectedEpoch(output.versionId, output.selectedEpoch, db);
  return { runId };
}
