import { and, eq, inArray, sql } from "drizzle-orm";

import {
  CorpusImportInvalidError,
  TagConflictError,
} from "../../domain/corpus/errors";
import {
  type CorpusManifest,
  checkManifestImageCount,
} from "../../domain/corpus/manifest";
import { classesAmong } from "../../domain/models/classes";
import { canonicalJson } from "../../lib/json/canonical";
import { insertImportedAnnotations } from "../annotations/public";
import { lockImage, markImagesUnclear } from "../images/public";
import {
  type Executor,
  mapBatches,
  operationTime,
  snapshot,
  transaction,
} from "../infra/db/client";
import {
  annotationHeads,
  images,
  modelSamples,
  modelSampleTags,
  models,
} from "../infra/db/schema";
import { lockCorpus, requireModel } from "../models/public";
import { releasePlacedPhotos } from "../photos/public";
import { listManifestRecords } from "./records";
import { insertLockedSamples, withTags } from "./samples";
import { insertModelTag, resolveTags } from "./tags";

export async function readCorpusManifest(
  modelId: string,
  tagName?: string,
): Promise<CorpusManifest | null> {
  return snapshot(async (db) => {
    const [model] = await db
      .select(manifestModel)
      .from(models)
      .where(eq(models.id, modelId));
    if (!model) return null;
    if (tagName === undefined) return buildManifest(model, undefined, db);
    const tag = await findTag(modelId, tagName, db);
    return tag ? buildManifest(model, tag, db) : null;
  });
}

async function findTag(model: string, name: string, db: Executor) {
  const [tag] = await db
    .select({ id: modelSampleTags.id, name: modelSampleTags.name })
    .from(modelSampleTags)
    .where(
      and(
        eq(modelSampleTags.modelId, model),
        sql`lower(${modelSampleTags.name})=lower(${name})`,
      ),
    );
  return tag;
}

const manifestModel = {
  id: models.id,
  classes: models.classes,
  area: models.area,
};

export function corpusManifest(
  modelId: string,
  tagId?: string,
): Promise<CorpusManifest> {
  return snapshot(async (db) => {
    const model = await requireModel(modelId, db);
    const [tag] = await resolveTags(modelId, tagId ? [tagId] : [], db);
    return buildManifest(model, tag, db);
  });
}
async function buildManifest(
  model: CorpusManifest["model"],
  tag: { id: string; name: string } | undefined,
  db: Executor,
): Promise<CorpusManifest> {
  const ids = tag ? [tag.id] : [];
  checkManifestImageCount(
    await db.$count(
      modelSamples,
      and(eq(modelSamples.modelId, model.id), withTags(ids)),
    ),
  );
  return {
    schemaVersion: 1,
    tag: tag?.name ?? null,
    model: { id: model.id, classes: model.classes, area: model.area },
    images: await listManifestRecords(model.id, db, ids, model.area),
  };
}

function listed(digests: string[]): string {
  return digests.join(", ");
}

/**
 * Additive-only import: rejects conflicting annotations, only adds `unclear` flags,
 * and ignores manifest detections, coverage, and model area in favor of local state.
 */
export async function importCorpus(
  manifest: CorpusManifest,
  rejectExistingTag = false,
  actor?: string,
) {
  return transaction(async (db) => {
    const model = await lockCorpus(manifest.model.id, db);
    const addedAt = await operationTime(db);
    if (!classesAmong(manifest.model.classes, model.classes)) {
      throw new CorpusImportInvalidError(
        `Model ${model.id} has classes ${listed(model.classes)}, not ${listed(manifest.model.classes)}`,
      );
    }
    let tag = null;
    if (manifest.tag !== null) {
      const existing = await findTag(model.id, manifest.tag, db);
      if (existing && rejectExistingTag)
        throw new TagConflictError("A tag with this name already exists");
      tag =
        existing ?? (await insertModelTag(model.id, manifest.tag, addedAt, db));
    }
    const digests = manifest.images.map((image) => image.digest).sort();
    for (const digest of digests) await lockImage(digest, db);
    const found = await mapBatches(digests, (batch) =>
      db
        .select({
          digest: images.id,
          width: images.width,
          height: images.height,
          bytes: images.bytes,
        })
        .from(images)
        .where(inArray(images.id, batch)),
    );
    const stored = new Map(found.map((image) => [image.digest, image]));
    const missing = digests.filter((digest) => !stored.has(digest));
    if (missing.length > 0) {
      throw new CorpusImportInvalidError(
        `Images are not stored: ${listed(missing)}`,
      );
    }
    const mismatched = manifest.images.filter((image) => {
      const storedImage = stored.get(image.digest)!;
      return (
        storedImage.width !== image.width ||
        storedImage.height !== image.height ||
        storedImage.bytes !== image.bytes
      );
    });
    if (mismatched.length > 0) {
      throw new CorpusImportInvalidError(
        `Images have other metadata here: ${listed(mismatched.map((image) => image.digest))}`,
      );
    }
    let reviewing = manifest.images.filter(
      (
        image,
      ): image is typeof image & {
        annotation: NonNullable<typeof image.annotation>;
      } => image.annotation !== null,
    );
    if (reviewing.length > 0) {
      const existing = await mapBatches(reviewing, (batch) =>
        db
          .select({
            digest: annotationHeads.imageId,
            complete: annotationHeads.complete,
            document: annotationHeads.document,
          })
          .from(annotationHeads)
          .where(
            and(
              eq(annotationHeads.modelId, model.id),
              inArray(
                annotationHeads.imageId,
                batch.map((i) => i.digest),
              ),
            ),
          ),
      );
      const byDigest = new Map(existing.map((r) => [r.digest, r]));
      const conflicting = reviewing.filter((i) => {
        const row = byDigest.get(i.digest);
        return (
          row &&
          (!row.complete ||
            canonicalJson(row.document) !== canonicalJson(i.annotation))
        );
      });
      reviewing = reviewing.filter((i) => !byDigest.has(i.digest));
      if (conflicting.length > 0) {
        throw new CorpusImportInvalidError(
          `Images are already reviewed for ${model.id}: ${listed(conflicting.map((image) => image.digest))}`,
        );
      }
    }
    await insertLockedSamples(
      model.id,
      manifest.images,
      tag ? [tag.id] : [],
      addedAt,
      db,
    );
    if (actor && actor !== "system")
      await releasePlacedPhotos(actor, digests, db);
    await markImagesUnclear(
      manifest.images
        .filter((image) => image.unclear)
        .map((image) => image.digest),
      db,
    );
    await insertImportedAnnotations(
      model.id,
      reviewing.map((image) => image.annotation),
      addedAt,
      db,
      actor,
    );
    return { modelId: model.id, tagId: tag?.id ?? null };
  });
}
