import { and, eq, inArray } from "drizzle-orm";

import type { InboxPhoto, InboxProgress } from "../../domain/photos/read-model";
import type { InboxPhotoInput } from "../../domain/photos/schema";
import {
  imageDishState,
  lockImage,
  requireStoredImage,
} from "../images/public";
import {
  database,
  type Executor,
  inTransaction,
  operationTime,
  queryBatches,
} from "../infra/db/client";
import { images, photoInbox } from "../infra/db/schema";

export async function addInboxPhoto(
  ownerId: string,
  { digest, filename }: InboxPhotoInput,
  executor?: Executor,
) {
  await inTransaction(executor, async (db) => {
    await lockImage(digest, db);
    await requireStoredImage(digest, db);
    const addedAt = await operationTime(db);
    await db
      .insert(photoInbox)
      .values({
        ownerId,
        imageId: digest,
        filename,
        addedAt,
      })
      .onConflictDoUpdate({
        target: [photoInbox.ownerId, photoInbox.imageId],
        set: { filename, addedAt },
      });
  });
}

/** Caller must lock and verify all image digests before calling. */
export async function addLockedInboxPhotos(
  ownerId: string,
  photos: readonly InboxPhotoInput[],
  db: Executor,
): Promise<void> {
  if (photos.length === 0) return;
  const addedAt = await operationTime(db);
  for (const batch of queryBatches(photos))
    await db
      .insert(photoInbox)
      .values(
        batch.map(({ digest, filename }) => ({
          ownerId,
          imageId: digest,
          filename,
          addedAt,
        })),
      )
      .onConflictDoNothing({
        target: [photoInbox.ownerId, photoInbox.imageId],
      });
}

export async function releasePlacedPhotos(
  owner: string,
  digests: string[],
  db: Executor,
) {
  for (const batch of queryBatches(digests))
    await db
      .delete(photoInbox)
      .where(
        and(eq(photoInbox.ownerId, owner), inArray(photoInbox.imageId, batch)),
      );
}

export async function removeInboxPhotos(owner: string, digests: string[]) {
  await releasePlacedPhotos(owner, digests, await database());
}

const byFilename = new Intl.Collator("en", { numeric: true });
export async function listInboxPhotos(owner: string): Promise<InboxPhoto[]> {
  const rows = await (
    await database()
  )
    .select({
      digest: images.id,
      filename: photoInbox.filename,
      addedAt: photoInbox.addedAt,
      width: images.width,
      height: images.height,
      bytes: images.bytes,
      dishAnalysis: images.dishAnalysis,
      dishOverride: images.dishOverride,
    })
    .from(photoInbox)
    .innerJoin(images, eq(images.id, photoInbox.imageId))
    .where(eq(photoInbox.ownerId, owner));
  return rows
    .map(({ dishAnalysis, dishOverride, ...photo }) => ({
      ...photo,
      addedAt: photo.addedAt.toISOString(),
      dishStatus: imageDishState({ ...photo, dishAnalysis, dishOverride })
        .status,
    }))
    .sort(
      (a, b) =>
        byFilename.compare(a.filename, b.filename) ||
        a.digest.localeCompare(b.digest),
    );
}

export async function inboxProgress(owner: string): Promise<InboxProgress> {
  const rows = await (
    await database()
  )
    .select({
      digest: images.id,
      width: images.width,
      height: images.height,
      dishAnalysis: images.dishAnalysis,
      dishOverride: images.dishOverride,
    })
    .from(photoInbox)
    .innerJoin(images, eq(images.id, photoInbox.imageId))
    .where(eq(photoInbox.ownerId, owner));
  return {
    photos: rows.length,
    waiting: rows
      .filter((row) => imageDishState(row).status === "pending")
      .map((row) => row.digest)
      .sort(),
  };
}
