import { desc, eq } from "drizzle-orm";

import { ValidationError } from "../../domain/errors";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import { chosenClasses, classesAmong } from "../../domain/models/classes";
import {
  ModelNameTakenError,
  ModelNotFoundError,
  ModelUsageConflictError,
  ModelVersionNotFoundError,
  VersionLifecycleConflictError,
} from "../../domain/models/errors";
import {
  DEFAULT_MODEL_ANNOTATION,
  DEFAULT_MODEL_AREA,
  type Model,
  type ModelRef,
  type ModelRequest,
  type ModelSettingsRequest,
  type ModelVersion,
  type ModelVersionRef,
  modelSchema,
  modelVersionSchema,
  sameModel,
  sameModelVersion,
} from "../../domain/models/schema";
import {
  database,
  type Executor,
  inTransaction,
  operationTime,
  single,
  transaction,
} from "../infra/db/client";
import { refusingUnique } from "../infra/db/errors";
import { models, modelVersions } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { heldBy, modelRecords } from "./records";

export function toModel(row: typeof models.$inferSelect): Model {
  return modelSchema.parse({
    id: row.id,
    name: row.name,
    classes: row.classes,
    numeratorClasses: row.numeratorClasses,
    denominatorClasses: row.denominatorClasses,
    area: row.area,
    annotation: row.annotation,
  });
}

export function toModelVersion(
  row: typeof modelVersions.$inferSelect,
): ModelVersion {
  return modelVersionSchema.parse({
    id: row.id,
    modelId: row.modelId,
    classes: row.classes,
    createdAt: row.createdAt.toISOString(),
    retiredAt: row.retiredAt?.toISOString() ?? null,
    source: row.source,
    artifact: row.artifact,
  });
}

export async function readModel(
  modelId: string,
  db: Executor,
): Promise<Model | null> {
  const [row] = await db.select().from(models).where(eq(models.id, modelId));
  return row ? toModel(row) : null;
}

export async function lockCorpus(model: string, db: Executor) {
  const [row] = await db
    .select({ id: models.id, classes: models.classes, area: models.area })
    .from(models)
    .where(eq(models.id, model))
    // Serialize corpus writers and model deletion while allowing annotation FK key-share locks.
    .for("no key update");
  if (!row) throw new ModelNotFoundError(`Unknown model: ${model}`);
  return row;
}

export async function requireModel(
  modelId: string,
  db: Executor,
): Promise<Model> {
  const model = await readModel(modelId, db);
  if (!model) throw new ModelNotFoundError(`Unknown model: ${modelId}`);
  return model;
}

export async function listModelVersions(
  modelId: string,
): Promise<ModelVersion[]> {
  const db = await database();
  return (
    await db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.modelId, modelId))
      .orderBy(desc(modelVersions.createdAt), desc(modelVersions.id))
      .limit(100)
  ).map(toModelVersion);
}

export async function readModelVersion(
  versionId: string,
  db: Executor,
): Promise<ModelVersion | null> {
  const [row] = await db
    .select()
    .from(modelVersions)
    .where(eq(modelVersions.id, versionId));
  return row ? toModelVersion(row) : null;
}

async function insertModel(model: Model, db: Executor): Promise<Model | null> {
  const [inserted] = await db
    .insert(models)
    .values(modelColumns(model))
    .onConflictDoNothing()
    .returning();
  return inserted ? toModel(inserted) : null;
}

/** Write-once model registration; idempotent re-registration preserves existing deployment settings. */
export async function registerModel(
  model: Model,
  db: Executor,
): Promise<Model> {
  const inserted = await insertModel(model, db);
  if (inserted) return inserted;
  const existing = await readModel(model.id, db);
  if (
    !existing ||
    !sameModel(existing, {
      ...model,
      numeratorClasses: existing.numeratorClasses,
      denominatorClasses: existing.denominatorClasses,
      area: existing.area,
      annotation: existing.annotation,
    })
  ) {
    throw new Error(
      `Model ${model.id} is already registered with different contents`,
    );
  }
  return existing;
}

class ModelInvalidError extends ValidationError {
  readonly code = "model_invalid";
}

export async function createModel(
  request: ModelRequest,
  db?: Executor,
): Promise<Model> {
  const parsed = modelSchema.safeParse({
    ...request,
    numeratorClasses: chosenClasses(
      request.classes,
      request.numeratorClasses ?? request.classes,
    ),
    denominatorClasses: chosenClasses(
      request.classes,
      request.denominatorClasses ?? request.classes,
    ),
    area: request.area ?? DEFAULT_MODEL_AREA,
    annotation: { ...DEFAULT_MODEL_ANNOTATION, ...request.annotation },
  });
  if (!parsed.success) {
    throw new ModelInvalidError(
      parsed.error.issues
        .map((issue) =>
          issue.path.length
            ? `${issue.path.join(".")}: ${issue.message}`
            : issue.message,
        )
        .join("; "),
    );
  }
  const model = parsed.data;
  db ??= await database();
  const created = single(
    await refusingUnique(
      "models_pkey",
      () => new ModelNameTakenError(`Model ${model.id} already exists`),
      () => db.insert(models).values(modelColumns(model)).returning(),
    ),
    "models",
  );
  return toModel(created);
}

export async function setModelSettings(
  request: ModelSettingsRequest,
  db?: Executor,
): Promise<Model> {
  db ??= await database();
  const { classes } = await requireModel(request.model, db);
  const [row] = await db
    .update(models)
    .set({
      numeratorClasses: chosenClasses(classes, request.numeratorClasses),
      denominatorClasses: chosenClasses(classes, request.denominatorClasses),
      area: request.area,
      annotation: request.annotation,
    })
    .where(eq(models.id, request.model))
    .returning();
  if (!row) throw new ModelNotFoundError(`Unknown model: ${request.model}`);
  return toModel(row);
}

// Lock the model row before counting references so concurrent inserts cannot race deletion.
export async function deleteModel(ref: ModelRef, db?: Executor): Promise<void> {
  await inTransaction(db, async (db) => {
    if (ref.model === SEED_DETECTOR.id)
      throw new ModelUsageConflictError(
        "The built-in seed detector is required",
      );
    const [taken] = await db
      .select({ id: models.id })
      .from(models)
      .where(eq(models.id, ref.model))
      .for("update");
    if (!taken) throw new ModelNotFoundError(`Unknown model: ${ref.model}`);
    const held = heldBy(await modelRecords(ref.model, db));
    if (held.length > 0) {
      throw new ModelUsageConflictError(
        `Model ${ref.model} is named by ${held.join(", ")} and cannot be deleted`,
      );
    }
    await db.delete(models).where(eq(models.id, ref.model));
  });
}

export async function registerModelVersion(
  version: ModelVersion,
  db: Executor,
  delivery: {
    weightsKey: string;
    selectedEpoch: number | null;
    trainingRecordId: string;
  },
): Promise<ModelVersion> {
  const model = await requireModel(version.modelId, db);
  if (!classesAmong(version.classes, model.classes)) {
    throw new Error(
      `Model version ${version.id} must find classes ${version.modelId} declares, in its order`,
    );
  }
  const [inserted] = await db
    .insert(modelVersions)
    .values({
      id: version.id,
      modelId: version.modelId,
      classes: [...version.classes],
      createdAt: new Date(version.createdAt),
      ...delivery,
      trainingAttempt:
        version.source.kind === "training_run"
          ? version.source.trainingAttempt
          : null,
      source: version.source,
      artifact: version.artifact,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted) {
    inferenceDemandChanged(db);
    return toModelVersion(inserted);
  }
  const existing = await readModelVersion(version.id, db);
  if (!existing || !sameModelVersion(existing, version)) {
    throw new Error(
      `Model version ${version.id} is already registered with different contents`,
    );
  }
  return existing;
}

export async function readCurrentVersionId(
  modelId: string,
  db: Executor,
): Promise<string | null> {
  const [row] = await db
    .select({ currentVersionId: models.currentVersionId })
    .from(models)
    .where(eq(models.id, modelId));
  if (!row) throw new ModelNotFoundError(`Unknown model: ${modelId}`);
  return row.currentVersionId;
}

export async function setCurrentVersion(
  ref: ModelVersionRef,
): Promise<ModelVersion> {
  return transaction(async (db) => {
    await lockCorpus(ref.model, db);
    const version = await readModelVersion(ref.version, db);
    if (!version?.artifact || version.modelId !== ref.model) {
      throw new ModelVersionNotFoundError(
        `${ref.model} has no version ${ref.version}`,
      );
    }
    if (version.retiredAt)
      throw new VersionLifecycleConflictError(
        "Restore this version before making it current",
      );
    await db
      .update(models)
      .set({ currentVersionId: version.id })
      .where(eq(models.id, ref.model));
    inferenceDemandChanged(db);
    return version;
  });
}

/** Names the epoch an imported version was taken from. Callers hold the version row. */
export async function recordSelectedEpoch(
  versionId: string,
  selectedEpoch: number | null,
  db: Executor,
): Promise<void> {
  await db
    .update(modelVersions)
    .set({ selectedEpoch })
    .where(eq(modelVersions.id, versionId));
}

async function changeRetirement(
  ref: ModelVersionRef,
  retire: boolean,
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
    await lockCorpus(ref.model, db);
    const version = await readModelVersion(ref.version, db);
    if (!version || version.modelId !== ref.model)
      throw new ModelVersionNotFoundError("Unknown model version");
    if (retire && (await readCurrentVersionId(ref.model, db)) === ref.version)
      throw new VersionLifecycleConflictError(
        "Select another current version before retiring this version",
      );
    if (!retire && !version.artifact)
      throw new VersionLifecycleConflictError(
        "Restoration requires a model artifact",
      );
    if (Boolean(version.retiredAt) === retire) return version;
    const updated = single(
      await db
        .update(modelVersions)
        .set({ retiredAt: retire ? await operationTime(db) : null })
        .where(eq(modelVersions.id, ref.version))
        .returning(),
      "model_versions",
    );
    inferenceDemandChanged(db);
    return toModelVersion(updated);
  });
}
export function retireModelVersion(ref: ModelVersionRef, db?: Executor) {
  return changeRetirement(ref, true, db);
}
export function restoreModelVersion(ref: ModelVersionRef, db?: Executor) {
  return changeRetirement(ref, false, db);
}

export async function listModels(db?: Executor): Promise<Model[]> {
  db ??= await database();
  const rows = await db.select().from(models).orderBy(models.id);
  return rows.map(toModel);
}

/** Registers builtin models on startup without overriding an existing current version selection. */
export async function installBuiltinModels(db: Executor): Promise<void> {
  await registerModel(SEED_DETECTOR, db);
}

function modelColumns(model: Model) {
  const {
    id,
    name,
    classes,
    numeratorClasses,
    denominatorClasses,
    area,
    annotation,
  } = model;
  return {
    id,
    name,
    classes: [...classes],
    numeratorClasses: [...numeratorClasses],
    denominatorClasses: [...denominatorClasses],
    area,
    annotation,
  };
}
