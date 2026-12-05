import { and, eq, inArray } from "drizzle-orm";

import type { InboxPhoto } from "../../domain/photos/read-model";
import type { InboxPhotoInput } from "../../domain/photos/schema";
import {
  lockImage,
  requireStoredImage,
  resolveDishCoverage,
} from "../images/public";
import {
  database,
  type Executor,
  operationTime,
  transaction,
} from "../infra/db/client";
import { images, photoInbox } from "../infra/db/schema";

export async function addInboxPhoto(
  ownerId: string,
  { digest, filename }: InboxPhotoInput,
) {
  await transaction(async (db) => {
    await lockImage(digest, db);
    await requireStoredImage(digest, db);
    await db
      .insert(photoInbox)
      .values({
        ownerId,
        imageId: digest,
        filename,
        addedAt: await operationTime(db),
      })
      .onConflictDoNothing();
  });
}

export async function releasePlacedPhotos(
  owner: string,
  digests: string[],
  db: Executor,
) {
  if (digests.length)
    await db
      .delete(photoInbox)
      .where(
        and(
          eq(photoInbox.ownerId, owner),
          inArray(photoInbox.imageId, digests),
        ),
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
      dish:
        resolveDishCoverage({ ...photo, dishAnalysis, dishOverride })
          .coverage !== null,
    }))
    .sort(
      (a, b) =>
        byFilename.compare(a.filename, b.filename) ||
        a.digest.localeCompare(b.digest),
    );
}
