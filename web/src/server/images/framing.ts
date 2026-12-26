import { eq } from "drizzle-orm";

import type { DishOverride } from "../../domain/images/coverage";
import { ImageSourceInvalidError } from "../../domain/images/errors";
import type { ImageRef } from "../../domain/images/schema";
import { afterCommit, type Executor, inTransaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { dishFramingDigest } from "./analysis";
import { kickImageAnalysis } from "./analysis-maintenance";
import { lockImage } from "./lock";
import { requireStoredImage } from "./records";

async function writeFraming(
  digest: string,
  override: DishOverride | null,
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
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
          ? {
              dishOverride: override,
              dishFramingDigest: dishFramingDigest({
                ...image,
                dishOverride: override,
              }),
            }
          : {
              dishOverride: null,
              dishFramingDigest: null,
              dishAnalysis: null,
              dishAnalysisAttemptedAt: null,
            },
      )
      .where(eq(images.id, digest));
    inferenceDemandChanged(db);
    if (!override) afterCommit(db, kickImageAnalysis);
  });
}
export function setImageDishOverride(
  { digest, override }: ImageRef & { override: DishOverride },
  db?: Executor,
) {
  return writeFraming(digest, override, db);
}
export function resetImageDishOverride({ digest }: ImageRef, db?: Executor) {
  return writeFraming(digest, null, db);
}
