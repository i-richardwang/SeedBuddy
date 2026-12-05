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
  transaction,
} from "../infra/db/client";
import { modelUploads, modelVersions } from "../infra/db/schema";
import { contentDigest, documentDigest } from "../infra/digest";
import { lockOfflineRecord } from "./offline-record";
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

function bundleDigest(bundle: ModelBundle): string {
  return documentDigest(bundle);
}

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
    row.weightsKey.split("/").length !== 3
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

/** Register the uploaded weights and their offline training record in the same transaction. */
export async function registerUploadedModel(
  uploadId: string,
  legacy: { key: string; digest: string } | null,
  runId: string | undefined,
  at: Date,
  db: Executor,
): Promise<ModelVersion> {
  const row = await requireUpload(uploadId, at, db);
  if (row.versionId) {
    const registered = await readModelVersion(row.versionId, db);
    if (registered) return registered;
  }
  const origin: ModelVersion["source"] = {
    kind: "import",
    bundleDigest: bundleDigest(row.bundle),
    provenance: row.bundle.provenance,
  };
  const id = modelBundleVersionId(row.modelId, row.bundle, origin);
  const existing = await readModelVersion(id, db);
  if (existing) {
    await db
      .update(modelUploads)
      .set({ versionId: id })
      .where(eq(modelUploads.id, uploadId));
    return existing;
  }
  const digest =
    row.artifactDigest ??
    (legacy?.key === row.weightsKey ? legacy.digest : null);
  if (!digest)
    throw new ModelPublicationInvalidError(
      "Upload weights before registering the version",
    );
  const record = await lockOfflineRecord(
    row.modelId,
    runId ?? `train-${contentDigest(id)}`,
    { recipe: row.bundle.training, corpus: row.bundle.provenance.corpus },
    at,
    db,
  );
  const version = await registerModelVersion(
    modelVersionSchema.parse({
      id,
      modelId: row.modelId,
      classes: row.bundle.classes,
      createdAt: at.toISOString(),
      source: origin,
      artifact: {
        kind: "ultralytics",
        digest,
        weights: row.bundle.weights,
        inference: row.bundle.inference,
        validation: row.bundle.validation,
        training: row.bundle.training,
      },
    }),
    db,
    {
      trainingRecordId: record.id,
      weightsKey: row.weightsKey,
      selectedEpoch: row.bundle.provenance.selectedEpoch,
    },
  );
  await db
    .update(modelUploads)
    .set({ versionId: id })
    .where(eq(modelUploads.id, uploadId));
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

/** New reservations never reuse a collected key. A reservation or published version roots its bytes. */
export async function collectUnreferencedModelWeights(): Promise<string[]> {
  const db = await database();
  const at = await operationTime(db);
  await db.delete(modelUploads).where(lt(modelUploads.expiresAt, at));
  const removed: string[] = [];
  const keys = await listBlobs("model-artifacts/");
  for (let offset = 0; offset < keys.length; offset += 500) {
    const chunk = keys.slice(offset, offset + 500);
    const rooted = await db
      .select({ key: modelVersions.weightsKey })
      .from(modelVersions)
      .where(inArray(modelVersions.weightsKey, chunk))
      .union(
        db
          .select({ key: modelUploads.weightsKey })
          .from(modelUploads)
          .where(inArray(modelUploads.weightsKey, chunk)),
      );
    const live = new Set(rooted.map((row) => row.key));
    for (const key of chunk) {
      if (live.has(key)) continue;
      await removeBlob(key);
      removed.push(key);
    }
  }
  return removed;
}
