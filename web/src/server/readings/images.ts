import { and, eq, exists, type SQLWrapper, sql } from "drizzle-orm";
import { alias, type PgSelect } from "drizzle-orm/pg-core";

import { projectScan } from "../../domain/annotation/changesets";
import {
  annotationReading,
  type ImageReadings,
  type Review,
} from "../../domain/annotation/readings";
import type {
  AnnotationDocument,
  AnnotationRef,
} from "../../domain/annotation/schema";
import type { AnnotationProgress } from "../../domain/annotation-runs/schema";
import type { DetectionResult } from "../../domain/detection/schema";
import {
  type DetectionUncertainty,
  LOW_CONFIDENCE_SCORE,
} from "../../domain/detection/uncertainty";
import { ImageNotFoundError } from "../../domain/images/errors";
import type { Tally } from "../../domain/models/classes";
import {
  pendingImageOps,
  pendingImageScans,
  pendingImageStats,
} from "../annotations/public";
import { atFreshOutcome, currentVersion } from "../inference/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  annotationHeads,
  annotationRuns,
  images,
  inferenceOutcomes,
} from "../infra/db/schema";

// Subqueries alias their tables so outer-query columns from the same table are never shadowed.

export function hasConfirmedAnnotation(
  imageId: SQLWrapper,
  modelId: SQLWrapper,
) {
  const annotation = alias(annotationHeads, "confirmed_annotation");
  return exists(
    sql`(select 1 from ${annotationHeads} as ${annotation} where ${annotation.imageId} = ${imageId} and ${annotation.modelId} = ${modelId} and ${annotation.complete})`,
  );
}

/** Uses fixed table aliases; join at most once per query. */
export function imageReadings({
  imageId,
  modelId,
}: {
  imageId: SQLWrapper;
  modelId: SQLWrapper | string;
}) {
  const annotation = alias(annotationHeads, "reading_annotations");
  const active = alias(annotationRuns, "reading_runs");
  return {
    revisionId: annotation.revisionId,
    complete: sql<boolean>`coalesce(${annotation.complete},false)`,
    annotation: sql<AnnotationDocument | null>`${annotation.document}`,
    ...pendingImageStats(imageId, modelId),
    annotationTally: sql<Tally | null>`case when ${annotation.complete} then ${annotation.tally} else null end`,
    progress: sql<AnnotationProgress | null>`case when ${active.id} is null then null else jsonb_build_object('completed', ${active.completed}, 'total', ${active.total}) end`,
    join<Query extends PgSelect>(query: Query) {
      return query
        .leftJoin(
          annotation,
          and(eq(annotation.imageId, imageId), eq(annotation.modelId, modelId)),
        )
        .leftJoin(
          active,
          and(
            eq(active.imageId, imageId),
            eq(active.modelId, modelId),
            eq(active.status, "running"),
          ),
        );
    },
  };
}

export type JoinedReadings = ReturnType<typeof imageReadings>;

/** Summarizes a stored detection's box scores; null without any. Opens the whole document, so read few at a time. */
export function detectionUncertainty(document: SQLWrapper) {
  return sql<DetectionUncertainty | null>`(
    select jsonb_build_object('boxes', count(*), 'lowConfidenceCount', count(*) filter (where scored.score < ${sql.raw(String(LOW_CONFIDENCE_SCORE))}), 'minScore', min(scored.score))
    from (select (instance->>'score')::float8 as score from jsonb_array_elements(${document}->'instances') instance) scored
    having count(scored.score) > 0)`;
}

/** The fresh detection, if any. Uses a fixed table alias; join at most once per query. */
export function imageDetection({
  imageId,
  version,
}: {
  imageId: SQLWrapper;
  version: SQLWrapper;
}) {
  const detection = alias(inferenceOutcomes, "reading_detections");
  return {
    detected: sql<boolean>`${detection.imageId} is not null`,
    detection: sql<DetectionResult | null>`${detection.document}`,
    detectionTally: sql<Tally | null>`${detection.tally}`,
    framingDigest: sql<string | null>`${detection.framingDigest}`,
    uncertainty: detectionUncertainty(detection.document),
    join<Query extends PgSelect>(query: Query) {
      return query.leftJoin(
        detection,
        atFreshOutcome(detection, imageId, version),
      );
    },
  };
}

export async function readAnnotationReading(ref: AnnotationRef) {
  const readings = await snapshot((db) => readReadings(ref, db));
  if (!readings) throw new ImageNotFoundError("Image not found");
  return annotationReading(readings);
}

export async function readReadings(
  ref: AnnotationRef,
  db: Executor,
  versionId?: string | null,
): Promise<ImageReadings | null> {
  const readings = imageReadings({ imageId: images.id, modelId: ref.modelId });
  const detection = imageDetection({
    imageId: images.id,
    version:
      versionId === undefined
        ? currentVersion(ref.modelId)
        : sql`${versionId}::text`,
  });
  const [row] = await detection
    .join(
      readings.join(
        db
          .select({
            revisionId: readings.revisionId,
            complete: readings.complete,
            width: images.width,
            height: images.height,
            detection: detection.detection,
            annotation: readings.annotation,
            progress: readings.progress,
          })
          .from(images)
          .$dynamic(),
      ),
    )
    .where(eq(images.id, ref.digest));
  if (!row) return null;
  const [ops, scans] = await Promise.all([
    pendingImageOps(ref, db),
    pendingImageScans(ref, db),
  ]);
  const pendingAi = ops.map((item) => ({
    ...item,
    createdAt: item.createdAt.toISOString(),
  }));
  const [scan] = scans;
  return {
    ref,
    ...row,
    pendingAi,
    pendingScan: scan
      ? {
          changesetId: scan.changesetId,
          initial: !row.annotation,
          instances: projectScan(
            row.annotation?.instances ?? [],
            ops
              .filter((op) => op.changesetId === scan.changesetId)
              .map((op) => op.delta),
            "human",
          ),
        }
      : null,
  };
}

export async function readReview(
  ref: AnnotationRef,
  filename: string,
  db: Executor,
  versionId?: string | null,
): Promise<Omit<Review, "validation"> | null> {
  const readings = await readReadings(ref, db, versionId);
  return readings && { ...readings, filename };
}
