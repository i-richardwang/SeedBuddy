import { and, asc, eq, isNull, lt, or, sql } from "drizzle-orm";

import { createSingleFlight } from "../../lib/async/work";
import { readBlob } from "../infra/blobs/store";
import { database, operationTime, transaction } from "../infra/db/client";
import { images } from "../infra/db/schema";
import { analyzeImage } from "./analysis";
import { DISH_RECIPE_ID } from "./dish-recipe";
import { imageBlobKey } from "./keys";

export const IMAGE_ANALYSIS_RETRY_MS = 15 * 60 * 1000;

interface RefreshOptions {
  limit?: number;
  attemptedBefore?: Date;
  signal?: AbortSignal;
}

function needsAnalysis() {
  return or(
    isNull(images.dishAnalysis),
    sql`${images.dishAnalysis}->>'recipe' <> ${DISH_RECIPE_ID}`,
  );
}

// Claim in a short transaction so image decoding never holds DB locks.
async function claimImage(attemptedBefore: Date) {
  return transaction(async (db) => {
    const [image] = await db
      .select({ id: images.id, width: images.width, height: images.height })
      .from(images)
      .where(
        and(
          needsAnalysis(),
          or(
            isNull(images.dishAnalysisAttemptedAt),
            lt(images.dishAnalysisAttemptedAt, attemptedBefore),
          ),
        ),
      )
      .orderBy(
        sql`${images.dishAnalysisAttemptedAt} asc nulls first`,
        asc(images.id),
      )
      .limit(1)
      .for("update", { skipLocked: true });
    if (!image) return null;
    const attemptedAt = await operationTime(db);
    await db
      .update(images)
      .set({ dishAnalysisAttemptedAt: attemptedAt })
      .where(eq(images.id, image.id));
    return { ...image, attemptedAt };
  });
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
      const image = await claimImage(attemptedBefore);
      if (!image) break;
      result.examined++;
      // Let blob store transport errors propagate to trigger scheduler backoff.
      const bytes = await readBlob(imageBlobKey(image.id));
      let analysis = null;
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
      }
      if (!analysis) {
        result.failed++;
        continue;
      }
      // Guard against overwriting results from a newer ingestion or retry.
      const updated = await (
        await database()
      )
        .update(images)
        .set({ dishAnalysis: analysis })
        .where(
          and(
            eq(images.id, image.id),
            eq(images.dishAnalysisAttemptedAt, image.attemptedAt),
            needsAnalysis(),
          ),
        )
        .returning({ id: images.id });
      result.completed += updated.length;
      result.skipped += 1 - updated.length;
    }
    return { ...result, attemptedBefore };
  };
}

export const refreshImageAnalysis = createImageAnalysisRefresher();

const ensuringDish = createSingleFlight<void>();

export function ensureImageDishAnalyzed(digest: string): Promise<void> {
  return ensuringDish(digest, async () => {
    const db = await database();
    const [image] = await db
      .select({
        id: images.id,
        width: images.width,
        height: images.height,
        dishOverride: images.dishOverride,
        dishAnalysis: images.dishAnalysis,
      })
      .from(images)
      .where(eq(images.id, digest));
    if (
      !image ||
      image.dishOverride !== null ||
      image.dishAnalysis?.recipe === DISH_RECIPE_ID
    ) {
      return;
    }
    const bytes = await readBlob(imageBlobKey(image.id));
    let analysis = null;
    try {
      if (!bytes) throw new Error("Canonical image is missing");
      analysis = await analyzeImage({
        digest: image.id,
        width: image.width,
        height: image.height,
        bytes,
      });
    } catch (error) {
      console.error("Image analysis failed", { imageId: image.id }, error);
    }
    const attemptedAt = await operationTime(db);
    if (!analysis) {
      await db
        .update(images)
        .set({ dishAnalysisAttemptedAt: attemptedAt })
        .where(and(eq(images.id, image.id), needsAnalysis()));
      return;
    }
    await db
      .update(images)
      .set({ dishAnalysis: analysis, dishAnalysisAttemptedAt: attemptedAt })
      .where(and(eq(images.id, image.id), needsAnalysis()));
  });
}

let backgroundAnalysisEnabled = false;
let backgroundAnalysisDraining = false;
let backgroundAnalysisPending = false;

export function enableBackgroundImageAnalysis(): void {
  backgroundAnalysisEnabled = true;
}

export function kickImageAnalysis(): void {
  if (!backgroundAnalysisEnabled) return;
  if (backgroundAnalysisDraining) {
    backgroundAnalysisPending = true;
    return;
  }
  backgroundAnalysisDraining = true;
  void drainBackgroundImageAnalysis();
}

async function drainBackgroundImageAnalysis(): Promise<void> {
  let failed = false;
  try {
    do {
      backgroundAnalysisPending = false;
      let examined = 0;
      do {
        const result = await refreshImageAnalysis({ limit: 20 });
        examined = result.examined;
      } while (examined > 0);
    } while (backgroundAnalysisPending);
  } catch (error) {
    failed = true;
    backgroundAnalysisPending = false;
    console.error("Background image analysis failed", error);
  } finally {
    backgroundAnalysisDraining = false;
    if (!failed && backgroundAnalysisPending) kickImageAnalysis();
  }
}
