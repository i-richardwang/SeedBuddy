import { eq } from "drizzle-orm";

import type { DishOverride } from "../../domain/images/coverage";
import { ImageSourceInvalidError } from "../../domain/images/errors";
import type { ImageRef } from "../../domain/images/schema";
import { transaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { lockImage } from "./lock";
import { requireStoredImage } from "./records";

async function writeFraming(digest: string, override: DishOverride | null) {
  return transaction(async (db) => {
    await lockImage(digest, db);
    const image = await requireStoredImage(digest, db);
    if (override?.kind === "dish") {
      const { x, y, radius } = override.circle;
      if (
        x >= image.width ||
        y >= image.height ||
        radius > Math.max(image.width, image.height)
      )
        throw new ImageSourceInvalidError("Circle exceeds the image frame");
    }
    await db
      .update(images)
      .set(
        override
          ? { dishOverride: override }
          : {
              dishOverride: null,
              dishAnalysis: null,
              dishAnalysisAttemptedAt: null,
            },
      )
      .where(eq(images.id, digest));
  });
}
export function setImageDishOverride({
  digest,
  override,
}: ImageRef & { override: DishOverride }) {
  return writeFraming(digest, override);
}
export function resetImageDishOverride({ digest }: ImageRef) {
  return writeFraming(digest, null);
}
