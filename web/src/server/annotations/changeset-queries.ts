import {
  and,
  asc,
  desc,
  eq,
  exists,
  getTableColumns,
  isNotNull,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";

import { identifierLabel } from "../../domain/identifiers/schema";
import { outcomeIsFresh } from "../images/public";
import { database, type Executor } from "../infra/db/client";
import {
  annotationChangesets,
  annotationHeads,
  annotationRevisions,
  annotationRuns,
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
import { requireProposal } from "./changesets";
import { pendingImageStats } from "./pending";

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

/** Whether the image belongs to the model's validation split. */
function validationSample(imageId: SQLWrapper, modelId: string) {
  return sql<boolean>`exists (select 1 from ${modelSamples}
    where ${modelSamples.imageId} = ${imageId} and ${modelSamples.modelId} = ${modelId}
      and ${modelSamples.split} = 'val')`;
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
    .from(annotationChangesets)
    .where(eq(annotationChangesets.modelId, modelId))
    .orderBy(desc(annotationChangesets.createdAt));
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
      pending: sql<boolean>`coalesce(${changesetImages.scanStatus} = 'pending', false) or ${hasPendingTaskOps(db)}`,
    })
    .from(changesetImages)
    .innerJoin(images, eq(images.id, changesetImages.imageId))
    .innerJoin(
      annotationChangesets,
      eq(annotationChangesets.id, changesetImages.changesetId),
    )
    .where(
      and(
        eq(annotationChangesets.id, task),
        eq(annotationChangesets.modelId, modelId),
        eq(annotationChangesets.frozen, true),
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
  const submitted = and(
    eq(annotationChangesets.modelId, modelId),
    eq(annotationChangesets.frozen, true),
    id ? eq(annotationChangesets.id, id) : undefined,
  );
  const unconfirmedScan = eq(changesetImages.scanStatus, "pending");
  const imageStats = db
    .select({
      changesetId: changesetImages.changesetId,
      images: sql<number>`count(*)::int`.as("images"),
      valImages:
        sql<number>`(count(*) filter (where ${validationSample(changesetImages.imageId, modelId)}))::int`.as(
          "val_images",
        ),
      kind: sql<"initial" | "redraw" | "calibration">`case
        when bool_or(${changesetImages.kind} = 'patch') then 'calibration'
        when bool_and(${changesetImages.baseRevisionId} is null) then 'initial'
        else 'redraw' end`.as("kind"),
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
      annotationChangesets,
      and(eq(annotationChangesets.id, changesetImages.changesetId), submitted),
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
      annotationChangesets,
      and(eq(annotationChangesets.id, changesetOps.changesetId), submitted),
    )
    .groupBy(changesetOps.changesetId)
    .as("op_stats");
  const rows = await db
    .select({
      proposal: annotationChangesets,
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
    .from(annotationChangesets)
    .leftJoin(users, eq(users.id, annotationChangesets.actor))
    .leftJoin(imageStats, eq(imageStats.changesetId, annotationChangesets.id))
    .leftJoin(opStats, eq(opStats.changesetId, annotationChangesets.id))
    .where(submitted)
    .orderBy(
      desc(annotationChangesets.createdAt),
      desc(annotationChangesets.id),
    );
  return rows.map(({ proposal, ...stats }) => ({
    ...proposal,
    ...stats,
    createdAt: proposal.createdAt.toISOString(),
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
    images: members.map(({ kind, ...image }) => ({
      ...image,
      fullScan: kind === "scan",
      filename: image.filename ?? identifierLabel(image.imageId),
    })),
    // Readers see one field: the live conflict of a pending operation or the reason it ended.
    ops: ops.map(({ resolutionReason, ...op }) => ({
      ...op,
      conflict: op.conflict ?? resolutionReason,
    })),
  };
}

export async function changesetTask(modelId: string, id: string, db: Executor) {
  const [summary] = await summarizeChangesets(modelId, db, id);
  if (!summary) return null;
  return { summary, detail: await changesetItems(id, modelId, db) };
}
async function changesetMemberships(
  proposal: typeof annotationChangesets.$inferSelect,
  db: Executor,
) {
  const { id } = proposal;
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
        eq(modelSamples.modelId, proposal.modelId),
      ),
    );
}
export async function changesetDetail(id: string, db: Executor) {
  const proposal = await requireProposal(id, db);
  const { images, ops } = await changesetItems(id, proposal.modelId, db);
  const memberships = await changesetMemberships(proposal, db);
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
        eq(experiments.modelId, proposal.modelId),
      ),
    );
  const [opReceipts, changesetRevisions] = await Promise.all([
    db
      .select({
        opId: changesetOps.id,
        actor: annotationRevisions.actor,
        source: annotationRevisions.source,
        revisionId: annotationRevisions.id,
        at: annotationRevisions.createdAt,
        sequence: annotationRevisions.sequence,
        position: changesetOps.position,
      })
      .from(changesetOps)
      .innerJoin(
        annotationRevisions,
        eq(annotationRevisions.id, changesetOps.appliedRevisionId),
      )
      .where(eq(changesetOps.changesetId, id)),
    db
      .select({
        actor: annotationRevisions.actor,
        source: annotationRevisions.source,
        revisionId: annotationRevisions.id,
        at: annotationRevisions.createdAt,
        sequence: annotationRevisions.sequence,
      })
      .from(annotationRevisions)
      .where(eq(annotationRevisions.changesetId, id)),
  ]);
  const linkedRevisionIds = new Set(opReceipts.map((row) => row.revisionId));
  const receipts = [
    ...opReceipts,
    ...changesetRevisions
      .filter((row) => !linkedRevisionIds.has(row.revisionId))
      .map((row) => ({ ...row, opId: null, position: null })),
  ]
    .sort(
      (a, b) =>
        a.sequence - b.sequence ||
        (a.position === null
          ? b.position === null
            ? 0
            : 1
          : b.position === null
            ? -1
            : a.position - b.position),
    )
    .map(({ opId, actor, source, revisionId, at }) => ({
      opId,
      actor,
      source,
      revisionId,
      at,
    }));
  return { proposal, images, ops, memberships, cells, receipts };
}

function queueMembers(modelId: string | SQLWrapper | undefined, db: Executor) {
  return db
    .selectDistinct({
      digest: changesetImages.imageId,
      model: annotationChangesets.modelId,
    })
    .from(changesetImages)
    .innerJoin(
      annotationChangesets,
      eq(annotationChangesets.id, changesetImages.changesetId),
    )
    .where(
      and(
        modelId === undefined
          ? undefined
          : eq(annotationChangesets.modelId, modelId),
        eq(annotationChangesets.frozen, true),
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
      validation: validationSample(images.id, modelId),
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
