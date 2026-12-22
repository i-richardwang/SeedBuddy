import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  isNotNull,
  isNull,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";

import { identifierLabel } from "../../domain/identifiers/schema";
import { outcomeIsFresh } from "../images/public";
import { database, type Executor } from "../infra/db/client";
import {
  pendingImageStats,
  validationImage,
} from "../infra/db/pending-annotations";
import {
  annotationHeads,
  annotationRevisions,
  annotationRuns,
  annotationChangesets as batches,
  changesetImages,
  changesetOps,
  experimentObservationImages,
  experiments,
  images,
  inferenceOutcomes,
  modelSamples,
  models,
  users,
} from "../infra/db/schema";
import { requireBatch } from "./changesets";

// `imageId` must come from a joined query so Drizzle qualifies the column for correlated subqueries.
function imageFilename(imageId: SQLWrapper, modelId: string) {
  const cell = experimentObservationImages;
  return sql<string | null>`coalesce(
    (select ${modelSamples.filename} from ${modelSamples}
      where ${modelSamples.imageId} = ${imageId} and ${modelSamples.modelId} = ${modelId}
      order by ${modelSamples.filename} limit 1),
    (select ${cell.filename} from ${cell}
      inner join ${experiments} on ${experiments.id} = ${cell.experimentId}
      where ${cell.imageId} = ${imageId} and ${experiments.modelId} = ${modelId}
      order by ${cell.filename} limit 1))`;
}

export async function activeAnnotationRuns(modelId: string, db: Executor) {
  const rows = await db
    .select({
      id: annotationRuns.id,
      digest: annotationRuns.imageId,
      filename: imageFilename(annotationRuns.imageId, modelId),
      completed: annotationRuns.completed,
      total: annotationRuns.total,
      updatedAt: annotationRuns.updatedAt,
    })
    .from(annotationRuns)
    .innerJoin(images, eq(images.id, annotationRuns.imageId))
    .where(
      and(
        eq(annotationRuns.modelId, modelId),
        eq(annotationRuns.status, "running"),
      ),
    )
    .orderBy(desc(annotationRuns.updatedAt), annotationRuns.id);
  return rows.map((row) => ({
    ...row,
    filename: row.filename ?? identifierLabel(row.digest),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function annotationImageName(
  modelId: string,
  digest: string,
  db: Executor,
) {
  const [row] = await db
    .select({ filename: imageFilename(images.id, modelId) })
    .from(images)
    .innerJoin(models, eq(models.id, modelId))
    .where(eq(images.id, digest));
  return row?.filename ?? identifierLabel(digest);
}

export async function listChangesets(modelId: string, executor?: Executor) {
  return (executor ?? (await database()))
    .select()
    .from(batches)
    .where(eq(batches.modelId, modelId))
    .orderBy(desc(batches.createdAt));
}
function hasPendingTaskOps(db: Executor) {
  return exists(
    db
      .select({ one: sql`1` })
      .from(changesetOps)
      .where(
        and(
          eq(changesetOps.changesetId, changesetImages.changesetId),
          eq(changesetOps.imageId, changesetImages.imageId),
          eq(changesetOps.status, "pending"),
        ),
      ),
  );
}

export function taskImageMembers(modelId: string, task: string, db: Executor) {
  return db
    .select({
      digest: changesetImages.imageId,
      pending: sql<boolean>`coalesce(${changesetImages.scanStatus} = 'pending',false) or ${hasPendingTaskOps(db)}`,
    })
    .from(changesetImages)
    .innerJoin(images, eq(images.id, changesetImages.imageId))
    .innerJoin(batches, eq(batches.id, changesetImages.changesetId))
    .where(
      and(
        eq(batches.id, task),
        eq(batches.modelId, modelId),
        eq(batches.frozen, true),
      ),
    )
    .orderBy(
      imageFilename(changesetImages.imageId, modelId),
      desc(images.receivedAt),
      changesetImages.imageId,
    );
}

export async function changesetSummaries(modelId: string, db: Executor) {
  return summarizeChangesets(modelId, db);
}

async function summarizeChangesets(modelId: string, db: Executor, id?: string) {
  const batchFilter = and(
    eq(batches.modelId, modelId),
    eq(batches.frozen, true),
    id ? eq(batches.id, id) : undefined,
  );
  const valMember = db
    .select({ one: sql`1` })
    .from(modelSamples)
    .where(
      and(
        eq(modelSamples.imageId, changesetImages.imageId),
        eq(modelSamples.modelId, modelId),
        eq(modelSamples.split, "val"),
      ),
    );
  const unconfirmedScan = eq(changesetImages.scanStatus, "pending");
  const imageStats = db
    .select({
      changesetId: changesetImages.changesetId,
      images: sql<number>`count(*)::int`.as("images"),
      valImages:
        sql<number>`(count(*) filter (where ${exists(valMember)}))::int`.as(
          "val_images",
        ),
      kind: sql<"initial" | "redraw" | "calibration">`case
        when bool_and(${changesetImages.scanStatus} is not null and ${changesetImages.baseRevisionId} is null) then 'initial'
        when bool_and(${changesetImages.scanStatus} is not null) then 'redraw'
        else 'calibration' end`.as("kind"),
      unconfirmedScans:
        sql<number>`(count(*) filter (where ${unconfirmedScan}))::int`.as(
          "unconfirmed_scans",
        ),
      waitingImages:
        sql<number>`(count(*) filter (where ${unconfirmedScan} or ${hasPendingTaskOps(db)}))::int`.as(
          "waiting_images",
        ),
      filename: sql<
        string | null
      >`min(${imageFilename(changesetImages.imageId, modelId)})`.as("filename"),
    })
    .from(changesetImages)
    .innerJoin(
      batches,
      and(eq(batches.id, changesetImages.changesetId), batchFilter),
    )
    .groupBy(changesetImages.changesetId)
    .as("image_stats");
  const needsCheck = sql`(${changesetOps.op}->>'type' = 'flag' or coalesce((${changesetOps.op}->>'uncertain')::boolean, false) or ${changesetOps.conflict} is not null)`;
  const counted = (status: string, extra = sql`true`) =>
    sql<number>`(count(*) filter (where ${changesetOps.status} = ${status} and ${extra}))::int`;
  const opStats = db
    .select({
      changesetId: changesetOps.changesetId,
      ops: sql<number>`count(*)::int`.as("ops"),
      pending: counted("pending").as("pending"),
      pendingCheck: counted("pending", needsCheck).as("pending_check"),
      applied: counted("applied").as("applied"),
      rejected: counted("rejected").as("rejected"),
      reverted: counted("reverted").as("reverted"),
    })
    .from(changesetOps)
    .innerJoin(
      batches,
      and(eq(batches.id, changesetOps.changesetId), batchFilter),
    )
    .groupBy(changesetOps.changesetId)
    .as("op_stats");
  const rows = await db
    .select({
      batch: batches,
      actorName: users.name,
      images: sql<number>`coalesce(${imageStats.images}, 0)`,
      valImages: sql<number>`coalesce(${imageStats.valImages}, 0)`,
      kind: sql<
        "initial" | "redraw" | "calibration"
      >`coalesce(${imageStats.kind}, 'calibration')`,
      unconfirmedScans: sql<number>`coalesce(${imageStats.unconfirmedScans}, 0)`,
      waitingImages: sql<number>`coalesce(${imageStats.waitingImages}, 0)`,
      filename: imageStats.filename,
      ops: sql<number>`coalesce(${opStats.ops}, 0)`,
      pending: sql<number>`coalesce(${opStats.pending}, 0)`,
      pendingCheck: sql<number>`coalesce(${opStats.pendingCheck}, 0)`,
      applied: sql<number>`coalesce(${opStats.applied}, 0)`,
      rejected: sql<number>`coalesce(${opStats.rejected}, 0)`,
      reverted: sql<number>`coalesce(${opStats.reverted}, 0)`,
    })
    .from(batches)
    .leftJoin(users, eq(users.id, batches.actor))
    .leftJoin(imageStats, eq(imageStats.changesetId, batches.id))
    .leftJoin(opStats, eq(opStats.changesetId, batches.id))
    .where(batchFilter)
    .orderBy(desc(batches.createdAt), desc(batches.id));
  return rows.map(({ batch, ...stats }) => ({
    ...batch,
    ...stats,
    createdAt: batch.createdAt.toISOString(),
    images: Number(stats.images),
    valImages: Number(stats.valImages),
    unconfirmedScans: Number(stats.unconfirmedScans),
    waitingImages: Number(stats.waitingImages),
    ops: Number(stats.ops),
    pending: Number(stats.pending),
    pendingCheck: Number(stats.pendingCheck),
    applied: Number(stats.applied),
    rejected: Number(stats.rejected),
    reverted: Number(stats.reverted),
  }));
}
async function changesetItems(id: string, modelId: string, db: Executor) {
  const members = await db
    .select({
      ...getTableColumns(changesetImages),
      revisionId: annotationHeads.revisionId,
      complete: sql<boolean>`coalesce(${annotationHeads.complete}, false)`,
      filename: imageFilename(changesetImages.imageId, modelId),
    })
    .from(changesetImages)
    .innerJoin(images, eq(images.id, changesetImages.imageId))
    .leftJoin(
      annotationHeads,
      and(
        eq(annotationHeads.imageId, changesetImages.imageId),
        eq(annotationHeads.modelId, modelId),
      ),
    )
    .where(eq(changesetImages.changesetId, id))
    .orderBy(
      imageFilename(changesetImages.imageId, modelId),
      desc(images.receivedAt),
      changesetImages.imageId,
    );
  const ops = await db
    .select()
    .from(changesetOps)
    .where(eq(changesetOps.changesetId, id))
    .orderBy(asc(changesetOps.position));
  return {
    images: members.map((image) => ({
      ...image,
      fullScan: image.scanStatus !== null,
      filename: image.filename ?? identifierLabel(image.imageId),
    })),
    ops,
  };
}

export async function changesetTask(modelId: string, id: string, db: Executor) {
  const [summary] = await summarizeChangesets(modelId, db, id);
  if (!summary) return null;
  return { summary, detail: await changesetItems(id, modelId, db) };
}
async function changesetMemberships(
  batch: typeof batches.$inferSelect,
  db: Executor,
) {
  const { id } = batch;
  return db
    .select({
      imageId: modelSamples.imageId,
      split: modelSamples.split,
      filename: modelSamples.filename,
    })
    .from(changesetImages)
    .innerJoin(modelSamples, eq(modelSamples.imageId, changesetImages.imageId))
    .where(
      and(
        eq(changesetImages.changesetId, id),
        eq(modelSamples.modelId, batch.modelId),
      ),
    );
}
export async function changesetDetail(id: string, db: Executor) {
  const batch = await requireBatch(id, db);
  const { images, ops } = await changesetItems(id, batch.modelId, db);
  const memberships = await changesetMemberships(batch, db);
  const cell = experimentObservationImages;
  const cells = await db
    .select({
      imageId: cell.imageId,
      experiment: cell.experimentId,
      unit: cell.unitId,
      observation: cell.observationId,
      filename: cell.filename,
    })
    .from(changesetImages)
    .innerJoin(cell, eq(cell.imageId, changesetImages.imageId))
    .innerJoin(experiments, eq(experiments.id, cell.experimentId))
    .where(
      and(
        eq(changesetImages.changesetId, id),
        eq(experiments.modelId, batch.modelId),
      ),
    );
  const receipts = await db
    .select({
      opId: changesetOps.id,
      actor: annotationRevisions.actor,
      source: annotationRevisions.source,
      revisionId: annotationRevisions.id,
      at: annotationRevisions.createdAt,
    })
    .from(annotationRevisions)
    .leftJoin(
      changesetOps,
      and(
        eq(changesetOps.changesetId, id),
        eq(changesetOps.appliedRevisionId, annotationRevisions.id),
      ),
    )
    .where(
      or(
        and(eq(annotationRevisions.changesetId, id), isNull(changesetOps.id)),
        eq(changesetOps.changesetId, id),
      ),
    )
    .orderBy(asc(annotationRevisions.sequence), asc(changesetOps.position));
  return { batch, images, ops, memberships, cells, receipts };
}

function queueMembers(modelId: string | SQLWrapper | undefined, db: Executor) {
  return db
    .selectDistinct({ digest: changesetImages.imageId, model: batches.modelId })
    .from(changesetImages)
    .innerJoin(batches, eq(batches.id, changesetImages.changesetId))
    .where(
      and(
        modelId === undefined ? undefined : eq(batches.modelId, modelId),
        eq(batches.frozen, true),
        or(eq(changesetImages.scanStatus, "pending"), hasPendingTaskOps(db)),
      ),
    );
}

export function pendingImageCount(
  modelId: Parameters<typeof queueMembers>[0],
  db: Executor,
) {
  return db.$count(queueMembers(modelId, db).as("pending_images"));
}

export async function pendingImageMembers(
  modelId: string,
  db: Executor,
  include?: string,
) {
  const members = queueMembers(modelId, db).as("members");
  return db
    .select({
      digest: images.id,
      pending: sql<boolean>`${members.digest} is not null`,
    })
    .from(images)
    .leftJoin(members, eq(images.id, members.digest))
    .where(
      or(
        isNotNull(members.digest),
        include ? eq(images.id, include) : undefined,
      ),
    )
    .orderBy(
      imageFilename(images.id, modelId),
      desc(images.receivedAt),
      images.id,
    );
}
export async function pendingImageDigests(modelId: string, db: Executor) {
  return (await pendingImageMembers(modelId, db)).map((row) => row.digest);
}

export async function pendingImageQueue(modelId: string, db: Executor) {
  const members = queueMembers(modelId, db).as("queue_members");
  const stats = pendingImageStats(images.id, modelId);
  const filename = imageFilename(images.id, modelId);
  const rows = await db
    .select({
      digest: images.id,
      filename,
      state: sql<"reviewed" | "draft" | "detected" | "unread">`case
      when ${annotationHeads.complete} then 'reviewed'
      when ${annotationHeads.revisionId} is not null then 'draft'
      when ${inferenceOutcomes.imageId} is not null then 'detected'
      else 'unread' end`,
      pendingAiCount: stats.pendingOpCount,
      hasPendingScan: stats.hasPendingScan,
      hasPendingAi: stats.hasPendingAi,
      needsCheck: stats.needsCheck,
      validation: validationImage(images.id, modelId),
    })
    .from(members)
    .innerJoin(images, eq(images.id, members.digest))
    .innerJoin(models, eq(models.id, modelId))
    .leftJoin(
      annotationHeads,
      and(
        eq(annotationHeads.imageId, images.id),
        eq(annotationHeads.modelId, modelId),
      ),
    )
    .leftJoin(
      inferenceOutcomes,
      and(
        eq(inferenceOutcomes.imageId, images.id),
        eq(inferenceOutcomes.modelVersionId, models.currentVersionId),
        outcomeIsFresh(inferenceOutcomes),
      ),
    )
    .orderBy(filename, desc(images.receivedAt), images.id);
  return rows.map((row) => ({
    ...row,
    filename: row.filename ?? identifierLabel(row.digest),
  }));
}
