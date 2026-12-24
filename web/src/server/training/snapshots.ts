import { and, asc, eq, sql } from "drizzle-orm";

import type { AnnotationDocument } from "../../domain/annotation/schema";
import type { ModelArea } from "../../domain/models/area";
import type { Model } from "../../domain/models/schema";
import { TrainingRunConflictError } from "../../domain/training/errors";
import {
  IMAGE_SPLITS,
  type ImageSplit,
  MIN_SNAPSHOT_IMAGES,
  type TrainingSnapshot,
  trainingSnapshotSchema,
} from "../../domain/training/schema";
import type { AttemptOwner } from "../../domain/workers/schema";
import type { listReviewedRecords } from "../corpus/public";
import { type Executor, queryBatches, snapshot } from "../infra/db/client";
import {
  annotationRevisions,
  images,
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

type SnapshotModel = Pick<Model, "id" | "classes" | "area">;
export type ReviewedRecords = Awaited<ReturnType<typeof listReviewedRecords>>;

const awaitsDish = ({ framing }: ReviewedRecords[number]) =>
  framing.fallback === "pending" || framing.fallback === "obsolete";

/** The samples a dish model would read in full only because nobody has looked for their dish yet. */
export function awaitingDishAnalysis(
  { area }: Pick<Model, "area">,
  records: ReviewedRecords,
): string[] {
  return area === "dish"
    ? records.filter(awaitsDish).map(({ digest }) => digest)
    : [];
}

/** The culture dishes with samples on both sides, which nothing may be trained and scored on. */
export function dividedDishes(records: ReviewedRecords): string[] {
  const sides = new Map<string, Set<ImageSplit>>();
  for (const { dishId, split } of records)
    sides.set(dishId, (sides.get(dishId) ?? new Set()).add(split));
  return [...sides].flatMap(([dish, { size }]) => (size > 1 ? dish : []));
}

/**
 * Freezes the samples read under the model's lock as a content-addressed snapshot, or answers with
 * the one that has the same content. Its rows reference images directly, so their blobs stay.
 */
export async function createTrainingSnapshot(
  { id: modelId, classes, area }: SnapshotModel,
  reviewed: ReviewedRecords,
  at: Date,
  db: Executor,
): Promise<TrainingSnapshot> {
  if (dividedDishes(reviewed).length)
    throw new Error(`Dishes on both sides of the split of ${modelId}`);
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
    .map(({ digest, split, annotation, revisionId, framing }) => ({
      digest,
      split,
      annotation,
      revisionId,
      coverage: area === "dish" ? framing.coverage : null,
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
      ? reviewed.flatMap(({ digest, framing }) =>
          framing.fallback
            ? [{ imageId: digest, reason: framing.fallback }]
            : [],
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
