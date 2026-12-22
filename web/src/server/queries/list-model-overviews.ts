import { and, eq, type SQLWrapper, sql } from "drizzle-orm";

import type { ModelOverview } from "../../domain/models/read-model";
import { corpusTrainingProfile } from "../../domain/training/recipes";
import { pendingImageCount } from "../annotations/public";
import { withTags } from "../corpus/public";
import { resolveDishCoverage } from "../images/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  annotationHeads,
  images,
  modelSamples,
  models,
} from "../infra/db/schema";
import { modelRecordCounts, toModel, toModelRecords } from "../models/public";

export function confirmedSampleCounts(
  model: SQLWrapper | string,
  db: Executor,
  tags?: string[],
) {
  return db
    .select({
      confirmed: sql<number>`count(*)::int`.as("confirmed"),
      confirmedTrain:
        sql<number>`(count(*) filter(where ${modelSamples.split}='train'))::int`.as(
          "confirmed_train",
        ),
      validation:
        sql<number>`(count(*) filter(where ${modelSamples.split}='val'))::int`.as(
          "validation",
        ),
    })
    .from(modelSamples)
    .innerJoin(
      annotationHeads,
      and(
        eq(annotationHeads.modelId, modelSamples.modelId),
        eq(annotationHeads.imageId, modelSamples.imageId),
      ),
    )
    .where(
      and(
        eq(modelSamples.modelId, model),
        eq(annotationHeads.complete, true),
        withTags(tags),
      ),
    );
}

export async function medianTrainingFrame(
  model: string,
  db: Executor,
  tags?: string[],
) {
  const rows = await db
    .select({
      area: models.area,
      width: images.width,
      height: images.height,
      dishOverride: images.dishOverride,
      dishAnalysis: images.dishAnalysis,
    })
    .from(modelSamples)
    .innerJoin(models, eq(models.id, modelSamples.modelId))
    .innerJoin(images, eq(images.id, modelSamples.imageId))
    .innerJoin(
      annotationHeads,
      and(
        eq(annotationHeads.modelId, modelSamples.modelId),
        eq(annotationHeads.imageId, modelSamples.imageId),
      ),
    )
    .where(
      and(
        eq(modelSamples.modelId, model),
        eq(modelSamples.split, "train"),
        eq(annotationHeads.complete, true),
        withTags(tags),
      ),
    );
  return corpusTrainingProfile(
    rows.map((row) => ({
      ...row,
      split: "train",
      coverage: row.area === "dish" ? resolveDishCoverage(row).coverage : null,
    })),
  ).medianFrameLongEdge;
}

export function scopedTrainingCounts(model: string, tags: string[]) {
  return snapshot(async (db) => {
    const [[counts], medianFrameLongEdge] = await Promise.all([
      confirmedSampleCounts(model, db, tags),
      medianTrainingFrame(model, db, tags),
    ]);
    return { ...counts!, medianFrameLongEdge };
  });
}

export function listModelOverviews(): Promise<ModelOverview[]> {
  return snapshot(async (db) => {
    const counts = confirmedSampleCounts(models.id, db).as("sample_counts");
    const rows = await db
      .select({
        model: models,
        confirmed: counts.confirmed,
        validation: counts.validation,
        activeTraining: sql<
          ModelOverview["activeTraining"]
        >`(select status from training_jobs where model_id=models.id and status in ('queued','running') limit 1)`,
        pendingAiImages: pendingImageCount(sql`models.id`, db),
        ...modelRecordCounts(models.id, db),
      })
      .from(models)
      .innerJoinLateral(counts, sql`true`)
      .orderBy(models.id);
    return rows.map((row) => ({
      currentVersionId: row.model.currentVersionId,
      pendingAiImages: row.pendingAiImages,
      confirmed: row.confirmed,
      validation: row.validation,
      activeTraining: row.activeTraining,
      model: toModel(row.model),
      records: toModelRecords(row),
    }));
  });
}
