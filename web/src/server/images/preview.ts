import sharp from "sharp";

import { MAX_SOURCE_IMAGE_PIXELS } from "../../domain/images/canonical";
import { createSingleFlight } from "../../lib/async/work";
import {
  blobExists,
  type OpenBlob,
  openBlob,
  putImmutableBlob,
  readBlob,
} from "../infra/blobs/store";
import { imageBlobKey, imagePreviewKey } from "./keys";
import { processImage } from "./processing";

// Previews preserve the full image frame so overlays align when scaled.
const EDGE_PIXELS = 2048;
const QUALITY = 60;

const preparing = createSingleFlight<boolean>();

export function prepareImagePreview(digest: string): Promise<boolean> {
  return preparing(digest, () =>
    processImage(async () => {
      const key = imagePreviewKey(digest);
      if (await blobExists(key)) return true;
      const source = await readBlob(imageBlobKey(digest));
      if (!source) return false;
      const preview = await sharp(source, {
        limitInputPixels: MAX_SOURCE_IMAGE_PIXELS,
      })
        .resize({
          width: EDGE_PIXELS,
          height: EDGE_PIXELS,
          fit: "inside",
          withoutEnlargement: true,
        })
        .avif({ quality: QUALITY, effort: 0 })
        .toBuffer();
      await putImmutableBlob(key, preview);
      return true;
    }),
  );
}

export async function openImagePreview(
  digest: string,
): Promise<OpenBlob | null> {
  const key = imagePreviewKey(digest);
  const stored = await openBlob(key);
  if (stored) return stored;
  return (await prepareImagePreview(digest)) ? openBlob(key) : null;
}
