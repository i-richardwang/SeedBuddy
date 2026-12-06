import { MAX_IMAGE_BYTES } from "../../domain/images/canonical";
import { ImageSourceInvalidError } from "../../domain/images/errors";
import { createSingleFlight } from "../../lib/async/work";
import { blobExists, putImmutableBlob } from "../infra/blobs/store";
import { type Executor, operationTime, transaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { kickImageAnalysis } from "./analysis-maintenance";
import { DISH_RECIPE_ID } from "./dish-recipe";
import {
  type CanonicalImage,
  canonicalImageSize,
  canonicalize,
} from "./ingest";
import { imageBlobKey } from "./keys";
import { lockImage } from "./lock";

interface StoredImage {
  digest: string;
  width: number;
  height: number;
  bytes: number;
}

function assertStorable(bytes: Uint8Array): void {
  if (bytes.byteLength === 0)
    throw new ImageSourceInvalidError("The image is empty");
  if (bytes.byteLength > MAX_IMAGE_BYTES) {
    throw new ImageSourceInvalidError(
      `The image exceeds ${MAX_IMAGE_BYTES / (1024 * 1024)} MiB`,
    );
  }
}

// Coordinated with GC via lockImage: immutable blobs must be written before the DB row roots them.
async function recordImage(
  image: CanonicalImage,
  db: Executor,
): Promise<StoredImage & { needsAnalysis: boolean }> {
  const { digest, bytes, width, height } = image;
  await lockImage(digest, db);
  const receivedAt = await operationTime(db);
  const [row] = await db
    .insert(images)
    .values({
      id: digest,
      width,
      height,
      bytes: bytes.byteLength,
      dishAnalysis: null,
      dishAnalysisAttemptedAt: null,
      receivedAt,
    })
    .onConflictDoUpdate({
      target: images.id,
      set: { receivedAt },
    })
    .returning({
      dishOverride: images.dishOverride,
      dishAnalysis: images.dishAnalysis,
    });
  return {
    digest,
    width,
    height,
    bytes: bytes.byteLength,
    needsAnalysis:
      row?.dishOverride == null && row?.dishAnalysis?.recipe !== DISH_RECIPE_ID,
  };
}

export async function storeImage(source: Uint8Array): Promise<StoredImage> {
  assertStorable(source);
  const image = await canonicalize(source);
  assertStorable(image.bytes);
  return store(image);
}

/** Stores pre-canonicalized bytes untouched to preserve digest identity across workbenches. */
export async function storeCanonicalImage(
  digest: string,
  bytes: Uint8Array,
): Promise<StoredImage> {
  assertStorable(bytes);
  if (contentDigest(bytes) !== digest) {
    throw new ImageSourceInvalidError(`The bytes do not hash to ${digest}`);
  }
  const { width, height } = await canonicalImageSize(bytes);
  return store({ digest, bytes, width, height });
}

const storing = createSingleFlight<StoredImage>();

function store(image: CanonicalImage): Promise<StoredImage> {
  return storing(image.digest, async () => {
    const key = imageBlobKey(image.digest);
    await putImmutableBlob(key, image.bytes);
    const { needsAnalysis, ...stored } = await transaction((db) =>
      recordImage(image, db),
    );
    // An older, identical orphan may have been swept while we waited for the lock.
    if (!(await blobExists(key))) await putImmutableBlob(key, image.bytes);
    if (needsAnalysis) kickImageAnalysis();
    return stored;
  });
}
