import { createHash } from "node:crypto";

import { eq, inArray, lt } from "drizzle-orm";

import type { ModelBundle } from "../../domain/models/bundle";
import { classesAmong } from "../../domain/models/classes";
import {
  ModelPublicationInvalidError,
  ModelUploadNotFoundError,
  ModelVersionNotFoundError,
} from "../../domain/models/errors";
import {
  type ModelVersion,
  modelVersionSchema,
} from "../../domain/models/schema";
import { canonicalJson } from "../../lib/json/canonical";
import {
  listBlobEntries,
  listBlobs,
  openBlob,
  putImmutableBlob,
  readBlob,
  removeBlob,
} from "../infra/blobs/store";
import {
  database,
  type Executor,
  operationTime,
  queryBatches,
  transaction,
} from "../infra/db/client";
import { ADVISORY_LOCK_CLASS, advisoryXactLock } from "../infra/db/locks";
import { modelUploads, modelVersions } from "../infra/db/schema";
import { contentDigest, documentDigest } from "../infra/digest";
import {
  readModelVersion,
  registerModelVersion,
  requireModel,
} from "./registry";

function modelBundleVersionId(
  modelId: string,
  bundle: ModelBundle,
  source: ModelVersion["source"],
): string {
  return `version-${documentDigest({ modelId, bundle, source })}`;
}

const UPLOAD_LIFETIME = 24 * 60 * 60 * 1000;

export function artifactDigest(
  weights: Uint8Array,
  inference: ModelBundle["inference"],
): string {
  return createHash("sha256")
    .update(weights)
    .update("\0")
    .update(canonicalJson(inference))
    .digest("hex");
}

export async function prepareModelUpload(modelId: string, bundle: ModelBundle) {
  const { selectedEpoch } = bundle.provenance;
  if (
    selectedEpoch !== null &&
    selectedEpoch > bundle.training.parameters.epochs
  )
    throw new ModelPublicationInvalidError(
      "Selected epoch exceeds the planned training length",
    );
  const db = await database();
  const model = await requireModel(modelId, db);
  if (!classesAmong(bundle.classes, model.classes))
    throw new ModelPublicationInvalidError(
      "Bundle classes must be the model's, in the model's order",
    );
  const uploadId = `upload-${documentDigest({ modelId, bundle })}`;
  const at = await operationTime(db);
  const expiresAt = new Date(at.getTime() + UPLOAD_LIFETIME);
  await db
    .insert(modelUploads)
    .values({
      id: uploadId,
      modelId,
      bundle,
      // Renewals keep the existing key. Recreating a collected reservation gets a
      // new key so a late PUT cannot overwrite or complete its successor.
      weightsKey: `model-artifacts/${uploadId}/${crypto.randomUUID()}/${bundle.weights.digest}`,
      expiresAt,
    })
    .onConflictDoUpdate({ target: modelUploads.id, set: { expiresAt } });
  return {
    uploadId,
    uploadPath: `/api/agent/model-uploads/${uploadId}/weights`,
    expiresAt: expiresAt.toISOString(),
  };
}

// Lock only the upload reservation, never the training run.
export async function uploadModelWeights(
  uploadId: string,
  weights: Uint8Array,
): Promise<void> {
  const db = await database();
  const row = await requireUpload(uploadId, await operationTime(db), db, false);
  if (
    weights.byteLength !== row.bundle.weights.bytes ||
    contentDigest(weights) !== row.bundle.weights.digest
  )
    throw new ModelPublicationInvalidError(
      "Weights differ from the bundle digest or size",
    );
  const digest = artifactDigest(weights, row.bundle.inference);
  await putImmutableBlob(row.weightsKey, weights);
  await transaction(async (db) => {
    const current = await requireUpload(uploadId, await operationTime(db), db);
    if (current.weightsKey !== row.weightsKey)
      throw new ModelPublicationInvalidError(
        "Upload reservation changed; retry the weights upload",
      );
    await db
      .update(modelUploads)
      .set({ artifactDigest: digest })
      .where(eq(modelUploads.id, uploadId));
  });
}

async function requireUpload(id: string, at: Date, db: Executor, lock = true) {
  const query = db.select().from(modelUploads).where(eq(modelUploads.id, id));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw new ModelUploadNotFoundError(`Unknown model upload: ${id}`);
  if (!row.versionId && row.expiresAt <= at)
    throw new ModelPublicationInvalidError(
      "Upload expired; prepare the bundle again",
    );
  return row;
}

/** Older reservations may have staged bytes but no recorded artifact digest. */
export async function legacyUploadDigest(id: string) {
  const db = await database();
  const row = await requireUpload(id, await operationTime(db), db, false);
  if (
    row.artifactDigest ||
    row.versionId ||
    row.weightsKey !== `model-artifacts/${id}/${row.bundle.weights.digest}`
  )
    return null;
  const bytes = await readBlob(row.weightsKey);
  if (
    !bytes ||
    bytes.byteLength !== row.bundle.weights.bytes ||
    contentDigest(bytes) !== row.bundle.weights.digest
  )
    return null;
  return {
    key: row.weightsKey,
    digest: artifactDigest(bytes, row.bundle.inference),
  };
}

interface UploadRegistration {
  uploadId: string;
  modelId: string;
  versionId: string;
  bundle: ModelBundle;
  source: ModelVersion["source"];
  artifactDigest: string;
  weightsKey: string;
}

/** Locks the reservation and answers with the version it already made, or what registering one needs. */
export async function openUploadRegistration(
  uploadId: string,
  legacy: { key: string; digest: string } | null,
  at: Date,
  db: Executor,
): Promise<
  { registered: ModelVersion } | { registered: null; draft: UploadRegistration }
> {
  const row = await requireUpload(uploadId, at, db);
  if (row.versionId) {
    const registered = await readModelVersion(row.versionId, db);
    if (registered) return { registered };
  }
  const source: ModelVersion["source"] = {
    kind: "import",
    bundleDigest: documentDigest(row.bundle),
    provenance: row.bundle.provenance,
  };
  const id = modelBundleVersionId(row.modelId, row.bundle, source);
  const existing = await readModelVersion(id, db);
  if (existing) {
    await db
      .update(modelUploads)
      .set({ versionId: id })
      .where(eq(modelUploads.id, uploadId));
    return { registered: existing };
  }
  const digest =
    row.artifactDigest ??
    (legacy?.key === row.weightsKey ? legacy.digest : null);
  if (!digest)
    throw new ModelPublicationInvalidError(
      "Upload weights before registering the version",
    );
  return {
    registered: null,
    draft: {
      uploadId,
      modelId: row.modelId,
      versionId: id,
      bundle: row.bundle,
      source,
      artifactDigest: digest,
      weightsKey: row.weightsKey,
    },
  };
}

/** Publishes an opened registration under the training record declared in the same transaction. */
export async function registerUploadedModel(
  draft: UploadRegistration,
  trainingRecordId: string,
  at: Date,
  db: Executor,
): Promise<ModelVersion> {
  const { bundle } = draft;
  const version = await registerModelVersion(
    modelVersionSchema.parse({
      id: draft.versionId,
      modelId: draft.modelId,
      classes: bundle.classes,
      createdAt: at.toISOString(),
      source: draft.source,
      artifact: {
        kind: "ultralytics",
        digest: draft.artifactDigest,
        weights: bundle.weights,
        inference: bundle.inference,
        validation: bundle.validation,
        training: bundle.training,
      },
    }),
    db,
    {
      trainingRecordId,
      weightsKey: draft.weightsKey,
      selectedEpoch: bundle.provenance.selectedEpoch,
    },
  );
  await db
    .update(modelUploads)
    .set({ versionId: version.id })
    .where(eq(modelUploads.id, draft.uploadId));
  return version;
}

export async function openModelWeights(versionId: string) {
  const db = await database();
  const [row] = await db
    .select()
    .from(modelVersions)
    .where(eq(modelVersions.id, versionId));
  if (!row)
    throw new ModelVersionNotFoundError(`Unknown model version: ${versionId}`);
  if (!row.weightsKey || !row.artifact)
    throw new ModelPublicationInvalidError(
      "Version has no downloadable weights",
    );
  const blob = await openBlob(row.weightsKey);
  if (!blob || blob.size !== row.artifact.weights.bytes)
    throw new Error("Published model weights are missing or corrupt");
  return blob;
}

const TRAINED_WEIGHTS = "model-weights/";

/** Trained weights are addressed by content, so runs with equal weights share one object. */
export function trainedWeightsKey(digest: string): string {
  return `${TRAINED_WEIGHTS}${digest}`;
}

/** Serializes registering a weights object with sweeping it. */
export async function lockModelWeights(
  key: string,
  db: Executor,
): Promise<void> {
  await advisoryXactLock(ADVISORY_LOCK_CLASS.modelWeights, key, db);
}

// Trained weights are written before the version that roots them.
const ORPHAN_GRACE_MS = 5 * 60 * 1000;

async function rootedWeights(keys: string[], db: Executor) {
  const rows = await db
    .select({ key: modelVersions.weightsKey })
    .from(modelVersions)
    .where(inArray(modelVersions.weightsKey, keys))
    .union(
      db
        .select({ key: modelUploads.weightsKey })
        .from(modelUploads)
        .where(inArray(modelUploads.weightsKey, keys)),
    );
  return new Set(rows.map((row) => row.key));
}

/**
 * Sweeps weights that neither an upload reservation nor a version roots. Reservations never
 * reuse a collected key, so uploads need no grace period.
 */
export async function collectUnreferencedModelWeights(
  suppliedAt?: Date,
): Promise<string[]> {
  const db = await database();
  const at = await operationTime(db, suppliedAt);
  await db.delete(modelUploads).where(lt(modelUploads.expiresAt, at));
  const cutoff = at.getTime() - ORPHAN_GRACE_MS;
  const [uploaded, trained] = await Promise.all([
    listBlobs("model-artifacts/"),
    listBlobEntries(TRAINED_WEIGHTS),
  ]);
  const keys = [
    ...uploaded,
    ...trained.flatMap(({ key, lastModified }) =>
      lastModified && lastModified.getTime() <= cutoff ? [key] : [],
    ),
  ];
  const removed: string[] = [];
  for (const chunk of queryBatches(keys)) {
    const live = await rootedWeights(chunk, db);
    for (const key of chunk) {
      if (live.has(key)) continue;
      const swept = await transaction(async (db) => {
        await lockModelWeights(key, db);
        if ((await rootedWeights([key], db)).size > 0) return false;
        await removeBlob(key);
        return true;
      });
      if (swept) removed.push(key);
    }
  }
  return removed;
}
