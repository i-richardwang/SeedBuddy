import { and, eq, sql } from "drizzle-orm";

import type { DetectionUncertainty } from "../../domain/detection/uncertainty";
import type { ObservationImageCell } from "../../domain/experiments/read-model";
import type { ImageAnalysisState } from "../../domain/experiments/schema";
import { dishCircleSql } from "../images/public";
import {
  atFreshOutcome,
  effectiveExperimentVersion,
  taskHasFailed,
  versionCanInfer,
} from "../inference/public";
import type { Executor } from "../infra/db/client";
import {
  annotationHeads,
  annotationRevisions,
  experimentObservationImages,
  experimentResultReleaseImages,
  experiments,
  images,
  inferenceOutcomes,
  inferenceTasks,
  legacyArchivedImagePins,
  models,
  modelVersions,
} from "../infra/db/schema";
import { detectionUncertainty } from "../readings/public";

const kept = experimentResultReleaseImages;
const photo = experimentObservationImages;

/** The dish as the experiment's model uses it. */
const photographedDish = sql`case when ${models.area} = 'dish' then ${dishCircleSql()} end`;

/**
 * Keeps, for a release, what every photograph of the experiment reads now. One statement, so a
 * photograph's annotation, detection and dish all come from the same moment.
 */
export async function keepLiveEvidence(
  release: string,
  experiment: string,
  db: Executor,
): Promise<void> {
  // The same detection the experiment shows: none while the latest attempt at the photograph failed.
  const shown = sql`${inferenceOutcomes.imageId} is not null and not (${versionCanInfer()} and ${taskHasFailed()})`;
  await db.insert(kept).select(
    db
      .select({
        releaseId: sql`${release}::uuid`.as("release_id"),
        imageId: photo.imageId,
        annotationRevisionId: annotationHeads.revisionId,
        detection:
          sql`case when ${shown} then ${inferenceOutcomes.document} end`.as(
            "detection",
          ),
        framingDigest:
          sql`case when ${shown} then ${inferenceOutcomes.framingDigest} end`.as(
            "framing_digest",
          ),
        dish: photographedDish.as("dish"),
        unclear: images.unclear,
      })
      .from(photo)
      .innerJoin(experiments, eq(experiments.id, photo.experimentId))
      .innerJoin(models, eq(models.id, experiments.modelId))
      .innerJoin(images, eq(images.id, photo.imageId))
      .leftJoin(
        annotationHeads,
        and(
          eq(annotationHeads.imageId, photo.imageId),
          eq(annotationHeads.modelId, experiments.modelId),
          annotationHeads.complete,
        ),
      )
      .leftJoin(modelVersions, eq(modelVersions.id, effectiveExperimentVersion))
      .leftJoin(
        inferenceOutcomes,
        atFreshOutcome(
          inferenceOutcomes,
          photo.imageId,
          effectiveExperimentVersion,
        ),
      )
      .leftJoin(
        inferenceTasks,
        and(
          eq(inferenceTasks.imageId, photo.imageId),
          eq(inferenceTasks.modelVersionId, effectiveExperimentVersion),
        ),
      )
      .where(eq(photo.experimentId, experiment))
      // The builder form would also demand the generated tally.
      .getSQL(),
  );
}

/** Keeps what one release kept for another, when an archived experiment is published again. */
export async function keepEvidenceOf(
  release: string,
  earlier: string,
  db: Executor,
): Promise<void> {
  await db.insert(kept).select(
    db
      .select({
        releaseId: sql`${release}::uuid`.as("release_id"),
        imageId: kept.imageId,
        annotationRevisionId: kept.annotationRevisionId,
        detection: kept.detection,
        framingDigest: kept.framingDigest,
        dish: kept.dish,
        unclear: kept.unclear,
      })
      .from(kept)
      .where(eq(kept.releaseId, earlier))
      .getSQL(),
  );
}

/**
 * Keeps what an experiment archived before releases had pinned. The pins say nothing of the framing,
 * and the dish is where it is known to be today.
 */
export async function keepLegacyPins(
  release: string,
  experiment: string,
  db: Executor,
): Promise<void> {
  const pin = legacyArchivedImagePins;
  await db.insert(kept).select(
    db
      .select({
        releaseId: sql`${release}::uuid`.as("release_id"),
        imageId: pin.imageId,
        annotationRevisionId: pin.revisionId,
        detection: pin.detection,
        framingDigest: sql`null::text`.as("framing_digest"),
        dish: photographedDish.as("dish"),
        unclear: pin.unclear,
      })
      .from(pin)
      .innerJoin(models, eq(models.id, pin.modelId))
      .innerJoin(images, eq(images.id, pin.imageId))
      .where(eq(pin.experimentId, experiment))
      .getSQL(),
  );
}

/** The experiment's photographs as the release being published kept them. */
export function keptCells(
  release: string,
  experiment: string,
  db: Executor,
): Promise<ObservationImageCell[]> {
  const detected = sql`${kept.detection} is not null`;
  return db
    .select({
      id: photo.id,
      unit: photo.unitId,
      observation: photo.observationId,
      digest: photo.imageId,
      filename: photo.filename,
      state: sql<ImageAnalysisState>`case
        when ${kept.annotationRevisionId} is not null then 'reviewed'
        when ${detected} then 'analyzed'
        else 'unread' end`,
      detectionTally: kept.detectionTally,
      detectionClasses: sql<
        string[]
      >`coalesce(${modelVersions.classes}, '[]'::jsonb)`,
      detectionVersionId: sql<
        string | null
      >`case when ${detected} then ${modelVersions.id} end`,
      framingDigest: kept.framingDigest,
      uncertainty: sql<DetectionUncertainty | null>`case when ${kept.annotationRevisionId} is null then ${detectionUncertainty(kept.detection)} end`,
      hasPendingAi: sql<boolean>`false`,
      annotationTally: annotationRevisions.tally,
      annotationRevisionId: kept.annotationRevisionId,
      error: sql<string | null>`null`,
      unclear: kept.unclear,
      dish: kept.dish,
    })
    .from(photo)
    .innerJoin(experiments, eq(experiments.id, photo.experimentId))
    .innerJoin(models, eq(models.id, experiments.modelId))
    .innerJoin(
      kept,
      and(eq(kept.releaseId, release), eq(kept.imageId, photo.imageId)),
    )
    .leftJoin(
      annotationRevisions,
      eq(annotationRevisions.id, kept.annotationRevisionId),
    )
    .leftJoin(modelVersions, eq(modelVersions.id, effectiveExperimentVersion))
    .where(eq(photo.experimentId, experiment));
}

/** One photograph as its archived experiment keeps it. Null when the experiment keeps none. */
export async function readKeptPhotograph(
  experiment: string,
  image: string,
  db: Executor,
) {
  const [row] = await db
    .select({
      revisionId: kept.annotationRevisionId,
      annotation: annotationRevisions.document,
      detection: kept.detection,
      unclear: kept.unclear,
    })
    .from(experiments)
    .innerJoin(kept, eq(kept.releaseId, experiments.archivedReleaseId))
    .leftJoin(
      annotationRevisions,
      eq(annotationRevisions.id, kept.annotationRevisionId),
    )
    .where(and(eq(experiments.id, experiment), eq(kept.imageId, image)));
  return row ?? null;
}
