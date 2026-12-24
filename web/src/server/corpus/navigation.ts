import { and, eq, or } from "drizzle-orm";

import {
  matchesSampleReview,
  type SampleFilters,
} from "../../domain/corpus/filters";
import { imageSteps } from "../../domain/images/steps";
import { pendingImageStats } from "../annotations/public";
import { imageDishState } from "../images/public";
import type { Executor } from "../infra/db/client";
import {
  annotationHeads,
  images,
  modelSamples,
  modelSampleTagItems,
} from "../infra/db/schema";
import { sampleOrder, withTags } from "./samples";
import { countDishSamples, trainedOnDish } from "./splits";
import { listModelTags } from "./tags";

export async function corpusNavigation(
  model: string,
  digest: string,
  filters: SampleFilters,
  db: Executor,
  includeSteps = true,
) {
  const [sample] = await db
    .select({
      digest: modelSamples.imageId,
      filename: modelSamples.filename,
      split: modelSamples.split,
      width: images.width,
      height: images.height,
      dishAnalysis: images.dishAnalysis,
      dishOverride: images.dishOverride,
      splitLocked: trainedOnDish(model, modelSamples.imageId),
    })
    .from(modelSamples)
    .innerJoin(images, eq(images.id, modelSamples.imageId))
    .where(
      and(eq(modelSamples.modelId, model), eq(modelSamples.imageId, digest)),
    );
  if (!sample) return null;
  const slice = and(
    filters.split ? eq(modelSamples.split, filters.split) : undefined,
    withTags(filters.tag ? [filters.tag] : []),
  );
  const rows = includeSteps
    ? await db
        .select({
          digest: modelSamples.imageId,
          filename: modelSamples.filename,
          complete: annotationHeads.complete,
          pending: pendingImageStats(modelSamples.imageId, model).hasPendingAi,
        })
        .from(modelSamples)
        .leftJoin(
          annotationHeads,
          and(
            eq(annotationHeads.modelId, modelSamples.modelId),
            eq(annotationHeads.imageId, modelSamples.imageId),
          ),
        )
        .where(
          and(
            eq(modelSamples.modelId, model),
            slice ? or(eq(modelSamples.imageId, digest), slice) : undefined,
          ),
        )
        .orderBy(...sampleOrder())
    : [];
  const members = rows
    .filter(
      (row) =>
        row.digest === digest ||
        matchesSampleReview(row.filename, !!row.complete, row.pending, filters),
    )
    .map((row) => ({
      digest: row.digest,
      pending: !row.complete || row.pending,
    }));
  const assigned = await db
    .select({ id: modelSampleTagItems.tagId })
    .from(modelSampleTagItems)
    .where(
      and(
        eq(modelSampleTagItems.modelId, model),
        eq(modelSampleTagItems.imageId, digest),
      ),
    );
  return {
    sample: {
      digest: sample.digest,
      filename: sample.filename,
      split: sample.split,
      splitLocked: sample.splitLocked,
      dishSamples: await countDishSamples(model, digest, db),
      dishStatus: imageDishState(sample).status,
      tags: assigned.map((t) => t.id),
    },
    tags: await listModelTags(model, db),
    steps: imageSteps(members, digest),
  };
}
