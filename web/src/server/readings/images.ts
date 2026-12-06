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
import { ImageNotFoundError } from "../../domain/images/errors";
import type { Tally } from "../../domain/models/classes";
import { currentVersion } from "../inference/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  pendingImageOps,
  pendingImageScans,
  pendingImageStats,
  validationImage,
} from "../infra/db/pending-annotations";
import {
  annotationRuns,
  annotations,
  images,
  inferenceOutcomes,
} from "../infra/db/schema";

// Subqueries alias their tables so outer-query columns from the same table are never shadowed.

export function hasConfirmedAnnotation(
  imageId: SQLWrapper,
  modelId: SQLWrapper,
) {
  const annotation = alias(annotations, "confirmed_annotation");
  return exists(
    sql`(select 1 from ${annotations} as ${annotation} where ${annotation.imageId} = ${imageId} and ${annotation.modelId} = ${modelId} and ${annotation.complete})`,
  );
}

export function hasDetection(imageId: SQLWrapper, version: SQLWrapper) {
  const outcome = alias(inferenceOutcomes, "detected_outcome");
  return exists(
    sql`(select 1 from ${inferenceOutcomes} as ${outcome} where ${outcome.imageId} = ${imageId} and ${outcome.modelVersionId} = ${version})`,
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
  const annotation = alias(annotations, "reading_annotations");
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

/** Uses a fixed table alias; join at most once per query. */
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
    join<Query extends PgSelect>(query: Query) {
      return query.leftJoin(
        detection,
        and(
          eq(detection.imageId, imageId),
          eq(detection.modelVersionId, version),
        ),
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
            validation: validationImage(images.id, ref.modelId),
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
): Promise<Review | null> {
  const readings = await readReadings(ref, db, versionId);
  return readings && { ...readings, filename };
}
