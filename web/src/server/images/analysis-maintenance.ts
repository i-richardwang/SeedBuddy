import { and, asc, eq, isNull, lt, not, or, sql } from "drizzle-orm";

import type { DishAnalysis } from "../../domain/images/coverage";
import { createDrain, createSingleFlight } from "../../lib/async/work";
import { readBlob } from "../infra/blobs/store";
import { database, operationTime, transaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import {
  analyzeImage,
  dishFramingDigest,
  dishFramingReadySql,
} from "./analysis";
import { imageBlobKey } from "./keys";

export const IMAGE_ANALYSIS_RETRY_MS = 15 * 60 * 1000;

interface RefreshOptions {
  limit?: number;
  attemptedBefore?: Date;
  signal?: AbortSignal;
}

// Claim in a short transaction so image decoding never holds DB locks.
async function claimImage(
  target: { digest: string } | { attemptedBefore: Date },
) {
  return transaction(async (db) => {
    const [image] = await db
      .select({ id: images.id, width: images.width, height: images.height })
      .from(images)
      .where(
        and(
          not(dishFramingReadySql()),
          "digest" in target
            ? eq(images.id, target.digest)
            : or(
                isNull(images.dishAnalysisAttemptedAt),
                lt(images.dishAnalysisAttemptedAt, target.attemptedBefore),
              ),
        ),
      )
      .orderBy(
        sql`${images.dishAnalysisAttemptedAt} asc nulls first`,
        asc(images.id),
      )
      .limit(1)
      .for("update", "attemptedBefore" in target ? { skipLocked: true } : {});
    if (!image) return null;
    const attemptedAt = await operationTime(db);
    await db
      .update(images)
      .set({ dishAnalysisAttemptedAt: attemptedAt })
      .where(eq(images.id, image.id));
    return { ...image, attemptedAt };
  });
}

async function analyzeClaim(
  image: NonNullable<Awaited<ReturnType<typeof claimImage>>>,
  analyze: typeof analyzeImage,
): Promise<"failed" | "completed" | "skipped"> {
  // Storage transport errors trigger scheduler backoff. Bad pixels fail only this image.
  const bytes = await readBlob(imageBlobKey(image.id));
  let analysis: DishAnalysis | null;
  try {
    if (!bytes) throw new Error("Canonical image is missing");
    analysis = await analyze({
      digest: image.id,
      width: image.width,
      height: image.height,
      bytes,
    });
  } catch (error) {
    console.error("Image analysis failed", { imageId: image.id }, error);
    return "failed";
  }
  if (!analysis) return "failed";
  const db = await database();
  const updated = await db
    .update(images)
    .set({
      dishAnalysis: analysis,
      dishFramingDigest: dishFramingDigest({
        ...image,
        dishAnalysis: analysis,
      }),
    })
    .where(
      and(
        eq(images.id, image.id),
        eq(images.dishAnalysisAttemptedAt, image.attemptedAt),
        not(dishFramingReadySql()),
      ),
    )
    .returning({ id: images.id });
  if (!updated.length) return "skipped";
  inferenceDemandChanged(db);
  return "completed";
}

// Preserve attempt timestamps on failure so retries stay fair across restarts.
export function createImageAnalysisRefresher(analyze = analyzeImage) {
  return async ({
    limit = 100,
    attemptedBefore,
    signal,
  }: RefreshOptions = {}) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      throw new Error("Analysis limit must be 1–1000");
    const at = await operationTime(await database());
    attemptedBefore ??= new Date(at.getTime() - IMAGE_ANALYSIS_RETRY_MS);
    if (
      !Number.isFinite(attemptedBefore.getTime()) ||
      attemptedBefore.getTime() > at.getTime() - IMAGE_ANALYSIS_RETRY_MS
    )
      throw new Error("Analysis cutoff must respect the retry interval");
    const result = { examined: 0, completed: 0, failed: 0, skipped: 0 };
    while (result.examined < limit && !signal?.aborted) {
      const image = await claimImage({ attemptedBefore });
      if (!image) break;
      result.examined++;
      result[await analyzeClaim(image, analyze)]++;
    }
    return { ...result, attemptedBefore };
  };
}

export const refreshImageAnalysis = createImageAnalysisRefresher();

const ensuringDish = createSingleFlight<void>();

export function ensureImageDishAnalyzed(digest: string): Promise<void> {
  return ensuringDish(digest, async () => {
    const image = await claimImage({ digest });
    if (image) await analyzeClaim(image, analyzeImage);
  });
}

const drainImageAnalysis = createDrain(
  async () => (await refreshImageAnalysis({ limit: 20 })).examined === 20,
  (error) => console.error("Background image analysis failed", error),
);

let backgroundEnabled = false;

export function enableBackgroundImageAnalysis(): void {
  backgroundEnabled = true;
}

export function kickImageAnalysis(): void {
  if (backgroundEnabled) drainImageAnalysis();
}
