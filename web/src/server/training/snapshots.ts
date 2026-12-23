import { and, asc, eq, sql } from "drizzle-orm";

import type { AnnotationDocument } from "../../domain/annotation/schema";
import type { ModelArea } from "../../domain/models/area";
import type { Model } from "../../domain/models/schema";
import { TrainingRunConflictError } from "../../domain/training/errors";
import {
  IMAGE_SPLITS,
  MIN_SNAPSHOT_IMAGES,
  type TrainingSnapshot,
  trainingSnapshotSchema,
} from "../../domain/training/schema";
import type { AttemptOwner } from "../../domain/workers/schema";
import {
  listPendingReviewedDishDigests,
  listReviewedRecords,
} from "../corpus/public";
import { ensureImageDishAnalyzed } from "../images/public";
import {
  database,
  type Executor,
  queryBatches,
  snapshot,
} from "../infra/db/client";
import {
  annotationRevisions,
  images,
  models,
  trainingSnapshotImages,
  trainingSnapshots,
} from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { requireOwnedRunningRun, requireTrainingRun } from "./runs-access";

async function snapshotImages(snapshotId: string, db: Executor) {
  return db
    .select({
      digest: trainingSnapshotImages.imageId,
      width: images.width,
      height: images.height,
      split: trainingSnapshotImages.split,
      coverage: trainingSnapshotImages.coverage,
      annotation: sql<AnnotationDocument>`coalesce(${annotationRevisions.document}, ${trainingSnapshotImages.annotation})`,
    })
    .from(trainingSnapshotImages)
    .innerJoin(images, eq(images.id, trainingSnapshotImages.imageId))
    .leftJoin(
      annotationRevisions,
      eq(annotationRevisions.id, trainingSnapshotImages.revisionId),
    )
    .where(eq(trainingSnapshotImages.snapshotId, snapshotId))
    .orderBy(asc(trainingSnapshotImages.imageId));
}

export async function readTrainingSnapshot(
  snapshotId: string,
  db: Executor,
): Promise<TrainingSnapshot | null> {
  const [row] = await db
    .select()
    .from(trainingSnapshots)
    .where(eq(trainingSnapshots.id, snapshotId));
  if (!row) return null;
  return trainingSnapshotSchema.parse({
    id: row.id,
    modelId: row.modelId,
    classes: row.classes,
    area: row.area,
    createdAt: row.createdAt.toISOString(),
    images: await snapshotImages(snapshotId, db),
  });
}

export async function readSnapshotTask(
  snapshotId: string,
  db: Executor,
): Promise<{ classes: string[]; area: ModelArea }> {
  const [row] = await db
    .select({
      classes: trainingSnapshots.classes,
      area: trainingSnapshots.area,
    })
    .from(trainingSnapshots)
    .where(eq(trainingSnapshots.id, snapshotId));
  if (!row) throw new Error(`Missing trainingSnapshots row: ${snapshotId}`);
  return row;
}

export async function settleTrainingSnapshotDishAnalysis(
  modelId: string,
  tagIds: string[] = [],
): Promise<void> {
  const db = await database();
  const [model] = await db
    .select({ area: models.area })
    .from(models)
    .where(eq(models.id, modelId));
  if (model?.area !== "dish") return;
  const pending = await listPendingReviewedDishDigests(modelId, db, tagIds);
  for (const digest of pending) await ensureImageDishAnalyzed(digest);
}

/** Creates or reuses a content-addressed snapshot; snapshot rows reference images directly to root their blobs against GC. */
export async function createTrainingSnapshot(
  { id: modelId, classes, area }: Pick<Model, "id" | "classes" | "area">,
  tagIds: string[],
  at: Date,
  db: Executor,
): Promise<TrainingSnapshot> {
  const reviewed = await listReviewedRecords(modelId, db, tagIds);
  if (reviewed.length < MIN_SNAPSHOT_IMAGES) {
    throw new TrainingRunConflictError(
      `Training requires at least ${MIN_SNAPSHOT_IMAGES} reviewed images`,
    );
  }
  for (const split of IMAGE_SPLITS) {
    if (!reviewed.some((record) => record.split === split))
      throw new TrainingRunConflictError(
        `Stable split has no ${split === "val" ? "validation" : "training"} image; select reviewed images from both splits`,
      );
  }
  // Identity follows the frozen content, even when a later revision has identical boxes.
  const entries = reviewed
    .map(({ digest, split, annotation, revisionId, dish }) => ({
      digest,
      split,
      annotation,
      revisionId,
      coverage: area === "dish" ? dish.coverage : null,
    }))
    .sort((a, b) => a.digest.localeCompare(b.digest));
  const members = entries.map(
    ({ revisionId: _revisionId, ...member }) => member,
  );
  const snapshotId = `snapshot-${documentDigest({ modelId, classes, area, members })}`;
  const existing = await readTrainingSnapshot(snapshotId, db);
  if (existing) return existing;
  await db.insert(trainingSnapshots).values({
    id: snapshotId,
    modelId,
    classes,
    area,
    createdAt: at,
  });
  for (const batch of queryBatches(entries))
    await db.insert(trainingSnapshotImages).values(
      batch.map(({ digest, split, coverage, revisionId }) => ({
        snapshotId,
        modelId,
        imageId: digest,
        split,
        coverage,
        revisionId,
      })),
    );
  const fallbacks =
    area === "dish"
      ? reviewed.flatMap(({ digest, dish }) =>
          dish.fallback ? [{ imageId: digest, reason: dish.fallback }] : [],
        )
      : [];
  if (fallbacks.length)
    console.info(
      `${JSON.stringify({
        event: "training-snapshot.full-image-coverage",
        snapshotId,
        images: fallbacks,
      })}\n`,
    );
  return requireSnapshot(snapshotId, db);
}

export async function snapshotForRun(runId: string, owner: AttemptOwner) {
  return snapshot(async (db) => {
    const stored = await requireTrainingRun(runId, db);
    const run = await requireOwnedRunningRun(stored, owner, db);
    return requireSnapshot(run.snapshotId, db);
  });
}

async function requireSnapshot(
  snapshotId: string,
  db: Executor,
): Promise<TrainingSnapshot> {
  const snapshot = await readTrainingSnapshot(snapshotId, db);
  if (!snapshot)
    throw new Error(`Missing trainingSnapshots row: ${snapshotId}`);
  return snapshot;
}

export async function verifyTrainingSnapshotImage(
  runId: string,
  digest: string,
  owner: AttemptOwner,
): Promise<boolean> {
  return snapshot(async (db) => {
    const run = await requireOwnedRunningRun(
      await requireTrainingRun(runId, db),
      owner,
      db,
    );
    const [member] = await db
      .select({ digest: trainingSnapshotImages.imageId })
      .from(trainingSnapshotImages)
      .where(
        and(
          eq(trainingSnapshotImages.snapshotId, run.snapshotId),
          eq(trainingSnapshotImages.imageId, digest),
        ),
      )
      .limit(1);
    return !!member;
  });
}
