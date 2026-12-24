import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";

import { imageDigestSchema } from "../../domain/images/schema";
import { listBlobEntries, removeBlob } from "../infra/blobs/store";
import {
  database,
  type Executor,
  operationTime,
  queryBatches,
  transaction,
} from "../infra/db/client";
import {
  annotationRevisions,
  annotationRuns,
  annotations,
  changesetImages,
  experimentObservationImages,
  experimentResultReleaseImages,
  images,
  legacyArchivedImagePins,
  modelSamples,
  photoInbox,
  trainingRecordTrainImages,
  trainingSnapshotImages,
} from "../infra/db/schema";
import { DISH_RECIPE_ID } from "./dish-recipe";
import { imageBlobKey, imagePreviewKey, imageRegionsPrefix } from "./keys";
import { lockImage } from "./lock";

// Retention window for uploaded but unsubmitted images before GC.
const GRACE_PERIOD_MS = 24 * 60 * 60 * 1000;

function unclaimed() {
  return sql`not exists (select 1 from ${experimentObservationImages} where ${experimentObservationImages.imageId} = ${images.id})
    and not exists (select 1 from ${experimentResultReleaseImages} where ${experimentResultReleaseImages.imageId} = ${images.id})
    and not exists (select 1 from ${legacyArchivedImagePins} where ${legacyArchivedImagePins.imageId} = ${images.id})
    and not exists (select 1 from ${photoInbox} where ${photoInbox.imageId} = ${images.id})
    and not exists (select 1 from ${modelSamples} where ${modelSamples.imageId} = ${images.id})
    and not exists (select 1 from ${trainingSnapshotImages} where ${trainingSnapshotImages.imageId} = ${images.id})
    and not exists (select 1 from ${trainingRecordTrainImages} where ${trainingRecordTrainImages.imageId} = ${images.id})
    and not exists (select 1 from ${changesetImages} where ${changesetImages.imageId} = ${images.id})
    and not exists (select 1 from ${annotationRuns} where ${annotationRuns.imageId} = ${images.id} and ${annotationRuns.status} <> 'cancelled')
    and not exists (select 1 from ${annotationRevisions} where ${annotationRevisions.imageId} = ${images.id})
    and not exists (select 1 from ${annotations} where ${annotations.imageId} = ${images.id})`;
}

type ReleaseImage = (image: string, db: Executor) => Promise<void>;

// Delete DB rows first; immutable blobs are swept only after rows are durably absent.
async function forgetExpiredImages(
  releaseImage: ReleaseImage,
  now: Date,
): Promise<void> {
  const cutoff = new Date(now.getTime() - GRACE_PERIOD_MS);
  const candidates = await (
    await database()
  )
    .select({ id: images.id })
    .from(images)
    .where(and(lte(images.receivedAt, cutoff), unclaimed()))
    .orderBy(asc(images.receivedAt), asc(images.id));
  for (const { id } of candidates) {
    await transaction(async (db) => {
      await lockImage(id, db);
      const expired = and(
        eq(images.id, id),
        lte(images.receivedAt, cutoff),
        unclaimed(),
      );
      if (!(await db.$count(images, expired))) return;
      await releaseImage(id, db);
      await db.delete(images).where(expired);
    });
  }
}

const ORPHAN_GRACE_MS = 5 * 60 * 1000;

async function sweepImageBlobs(now: Date): Promise<string[]> {
  const objects = new Map<string, string[]>();
  const [sources, previews, regions] = await Promise.all([
    listBlobEntries("images/"),
    listBlobEntries("image-previews/"),
    listBlobEntries("image-regions/"),
  ]);
  const cutoff = now.getTime() - ORPHAN_GRACE_MS;
  for (const { key, lastModified } of [...sources, ...previews, ...regions]) {
    if (!lastModified || lastModified.getTime() > cutoff) continue;
    const candidate = key.startsWith("image-regions/")
      ? key.split("/")[1]
      : key.split("/").at(-1);
    const parsed = imageDigestSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const digest = parsed.data;
    if (
      key !== imageBlobKey(digest) &&
      key !== imagePreviewKey(digest) &&
      !key.startsWith(imageRegionsPrefix(digest))
    )
      continue;
    if (
      key.startsWith(imageRegionsPrefix(digest)) &&
      !key.startsWith(`${imageRegionsPrefix(digest)}${DISH_RECIPE_ID}/`)
    ) {
      await removeBlob(key);
      continue;
    }
    const keys = objects.get(digest) ?? [];
    keys.push(key);
    objects.set(digest, keys);
  }
  const collected: string[] = [];
  const db = await database();
  const digests = [...objects.keys()];
  for (const chunk of queryBatches(digests)) {
    const rows = await db
      .select({ id: images.id })
      .from(images)
      .where(inArray(images.id, chunk));
    const live = new Set(rows.map((row) => row.id));
    for (const digest of chunk) {
      if (live.has(digest)) continue;
      const keys = objects.get(digest)!;
      const removed = await transaction(async (db) => {
        await lockImage(digest, db);
        const [row] = await db
          .select({ id: images.id })
          .from(images)
          .where(eq(images.id, digest));
        if (row) return false;
        for (const key of keys) await removeBlob(key);
        return true;
      });
      if (removed) collected.push(digest);
    }
  }
  return collected;
}

/**
 * `releaseImage` drops what other modules still keep for an image nothing claims, inside the
 * transaction that deletes it.
 */
export async function collectImages(
  releaseImage: ReleaseImage,
  suppliedAt?: Date,
): Promise<string[]> {
  const now = await operationTime(await database(), suppliedAt);
  await forgetExpiredImages(releaseImage, now);
  return sweepImageBlobs(now);
}
