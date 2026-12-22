import { and, asc, eq, not, sql } from "drizzle-orm";

import type { SampleOverview } from "../../domain/corpus/read-model";
import type { ModelArea } from "../../domain/models/area";
import {
  dishFramingReadySql,
  imageDishState,
  resolveDishCoverage,
} from "../images/public";
import {
  currentTaskStatus,
  currentVersion,
  runnableVersion,
} from "../inference/public";
import { database, type Executor } from "../infra/db/client";
import {
  annotationHeads,
  images,
  inferenceTasks,
  modelSamples,
  modelSampleTagItems,
} from "../infra/db/schema";
import { imageDetection, imageReadings } from "../readings/public";
import { sampleOrder, trainedWith, withTags } from "./samples";

const sampleFields = {
  digest: modelSamples.imageId,
  filename: modelSamples.filename,
  split: modelSamples.split,
};
const geometry = {
  width: images.width,
  height: images.height,
  dishAnalysis: images.dishAnalysis,
  dishOverride: images.dishOverride,
};
const membershipFields = {
  splitLocked: trainedWith(modelSamples.modelId, modelSamples.imageId),
  tags: sql<
    string[]
  >`array(select ${modelSampleTagItems.tagId}::text from ${modelSampleTagItems} where ${modelSampleTagItems.modelId}=${modelSamples.modelId} and ${modelSampleTagItems.imageId}=${modelSamples.imageId} order by ${modelSampleTagItems.tagId})`,
};
const confirmedAnnotation = and(
  eq(annotationHeads.modelId, modelSamples.modelId),
  eq(annotationHeads.imageId, modelSamples.imageId),
  eq(annotationHeads.complete, true),
);
const currentTask = and(
  eq(inferenceTasks.imageId, modelSamples.imageId),
  eq(
    inferenceTasks.modelVersionId,
    runnableVersion(currentVersion(modelSamples.modelId)),
  ),
);
function scope(modelId: string, tagIds?: string[]) {
  return and(eq(modelSamples.modelId, modelId), withTags(tagIds));
}
function sampleDetection() {
  return imageDetection({
    imageId: modelSamples.imageId,
    version: currentVersion(modelSamples.modelId),
  });
}

export async function listCorpusSamples(modelId: string, tagIds?: string[]) {
  const db = await database();
  return db
    .select({
      ...sampleFields,
      ...membershipFields,
      confirmed: sql<boolean>`${annotationHeads.imageId} is not null`,
    })
    .from(modelSamples)
    .leftJoin(annotationHeads, confirmedAnnotation)
    .where(scope(modelId, tagIds))
    .orderBy(...sampleOrder());
}

export async function listManifestRecords(
  modelId: string,
  db: Executor,
  tagIds: string[],
  area: ModelArea,
) {
  const detection = sampleDetection();
  const rows = await detection
    .join(
      db
        .select({
          ...sampleFields,
          ...geometry,
          bytes: images.bytes,
          annotation: annotationHeads.document,
          detection: detection.detection,
          unclear: images.unclear,
        })
        .from(modelSamples)
        .innerJoin(images, eq(images.id, modelSamples.imageId))
        .leftJoin(annotationHeads, confirmedAnnotation)
        .$dynamic(),
    )
    .where(scope(modelId, tagIds))
    .orderBy(...sampleOrder());
  return rows.map(({ dishAnalysis, dishOverride, ...image }) => ({
    ...image,
    coverage:
      area === "dish"
        ? resolveDishCoverage({ ...image, dishAnalysis, dishOverride }).coverage
        : null,
  }));
}

export async function listSampleOverviews(
  modelId: string,
  executor?: Executor,
  tagIds?: string[],
): Promise<SampleOverview[]> {
  const db = executor ?? (await database());
  const readings = imageReadings({
    imageId: modelSamples.imageId,
    modelId: modelSamples.modelId,
  });
  const detection = sampleDetection();
  const rows = await detection
    .join(
      readings.join(
        db
          .select({
            ...sampleFields,
            ...membershipFields,
            ...geometry,
            inferenceStatus: currentTaskStatus(),
            complete: readings.complete,
            annotationCount: sql<
              number | null
            >`jsonb_array_length(${readings.annotation}->'instances')`,
            detectionCount: sql<
              number | null
            >`jsonb_array_length(${detection.detection}->'instances')`,
            pendingAiCount: readings.pendingOpCount,
            hasPendingScan: readings.hasPendingScan,
            unclear: images.unclear,
          })
          .from(modelSamples)
          .innerJoin(images, eq(images.id, modelSamples.imageId))
          .leftJoin(inferenceTasks, currentTask)
          .$dynamic(),
      ),
    )
    .where(scope(modelId, tagIds))
    .orderBy(...sampleOrder());
  return rows.map(
    ({
      width,
      height,
      dishAnalysis,
      dishOverride,
      complete,
      annotationCount,
      ...sample
    }) => ({
      ...sample,
      dishStatus: imageDishState({ width, height, dishAnalysis, dishOverride })
        .status,
      state: complete
        ? "reviewed"
        : annotationCount !== null
          ? "draft"
          : sample.detectionCount !== null
            ? "detected"
            : "unread",
      reviewCount: complete ? annotationCount : null,
      draftCount: complete ? null : annotationCount,
      hasPendingAi: sample.pendingAiCount > 0 || sample.hasPendingScan,
      pendingAiInitial: annotationCount === null && sample.hasPendingScan,
    }),
  );
}

/** Digests what the samples table shows of each sample while readings and dish analyses arrive. */
export async function sampleProgress(
  modelId: string,
  db: Executor,
): Promise<string> {
  const readings = imageReadings({
    imageId: modelSamples.imageId,
    modelId: modelSamples.modelId,
  });
  const detection = sampleDetection();
  const [row] = await detection
    .join(
      readings.join(
        db
          .select({
            digest: sql<string>`md5(coalesce(string_agg(jsonb_build_array(
              ${modelSamples.imageId}, ${modelSamples.split}, ${readings.revisionId}, ${readings.complete},
              ${readings.pendingOpCount}, ${readings.hasPendingScan},
              ${detection.detected}, ${currentTaskStatus()},
              ${images.unclear}, ${images.dishAnalysis}, ${images.dishOverride}
            )::text, ',' order by ${modelSamples.imageId}), ''))`,
          })
          .from(modelSamples)
          .innerJoin(images, eq(images.id, modelSamples.imageId))
          .leftJoin(inferenceTasks, currentTask)
          .$dynamic(),
      ),
    )
    .where(scope(modelId));
  return row!.digest;
}

export async function listPendingReviewedDishDigests(
  modelId: string,
  db: Executor,
  tagIds?: string[],
): Promise<string[]> {
  const rows = await db
    .select({ digest: modelSamples.imageId })
    .from(modelSamples)
    .innerJoin(images, eq(images.id, modelSamples.imageId))
    .innerJoin(annotationHeads, confirmedAnnotation)
    .where(and(scope(modelId, tagIds), not(dishFramingReadySql())))
    .orderBy(asc(modelSamples.imageId));
  return rows.map((row) => row.digest);
}

export async function listReviewedRecords(
  modelId: string,
  db: Executor,
  tagIds?: string[],
) {
  const query = db
    .select({
      digest: modelSamples.imageId,
      split: modelSamples.split,
      ...geometry,
      annotation: annotationHeads.document,
      revisionId: annotationHeads.revisionId,
    })
    .from(modelSamples)
    .innerJoin(images, eq(images.id, modelSamples.imageId))
    .innerJoin(annotationHeads, confirmedAnnotation)
    .where(scope(modelId, tagIds))
    .orderBy(...sampleOrder());
  const rows = await query.for("share", { of: modelSamples });
  return rows.map(({ digest, split, annotation, revisionId, ...image }) => ({
    digest,
    split,
    annotation,
    revisionId,
    dish: resolveDishCoverage(image),
  }));
}
