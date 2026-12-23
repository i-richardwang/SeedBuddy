import { and, asc, desc, eq, type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { AnnotationRef } from "../../domain/annotation/schema";
import type { Executor } from "../infra/db/client";
import {
  annotationChangesets,
  changesetImages,
  changesetOps,
} from "../infra/db/schema";

/** Correlated aggregates over the submitted proposals that wait on one image and model. */
export function pendingImageStats(
  imageId: SQLWrapper,
  modelId: SQLWrapper | string,
) {
  const proposal = alias(annotationChangesets, "pending_proposal");
  const member = alias(changesetImages, "pending_member");
  const op = alias(changesetOps, "pending_op");
  const memberships = sql`
    from ${changesetImages} as ${member}
    join ${annotationChangesets} as ${proposal} on ${proposal.id} = ${member.changesetId}`;
  const matches = sql`${member.imageId} = ${imageId} and ${proposal.modelId} = ${modelId} and ${proposal.frozen}`;
  const pendingOps = sql`${memberships}
    join ${changesetOps} as ${op} on ${op.changesetId} = ${member.changesetId}
      and ${op.imageId} = ${member.imageId} and ${op.status} = 'pending'
    where ${matches}`;
  const hasPendingScan = sql<boolean>`exists (select 1 ${memberships}
    where ${matches} and ${member.scanStatus} = 'pending')`;
  return {
    pendingOpCount: sql<number>`(select count(*)::int ${pendingOps})`,
    hasPendingScan,
    hasPendingAi: sql<boolean>`(exists (select 1 ${pendingOps}) or ${hasPendingScan})`,
    needsCheck: sql<number>`(select count(*)::int ${pendingOps}
      and (${op.op}->>'type' = 'flag' or (${op.op}->>'uncertain')::boolean or ${op.conflict} is not null))`,
  };
}

/**
 * Digests which proposals wait on a model, or on one of its images, and which of them conflict.
 * A submitted proposal never changes, so its identity stands for its contents. Unlike a count,
 * this moves when one proposal takes another's place.
 */
export function pendingProposalsDigest(modelId: string, imageId?: SQLWrapper) {
  const proposal = alias(annotationChangesets, "waiting_proposal");
  const member = alias(changesetImages, "waiting_member");
  const op = alias(changesetOps, "waiting_op");
  const submitted = sql`${proposal.modelId} = ${modelId} and ${proposal.frozen}`;
  const digest = sql`md5(concat_ws('/',
    (select string_agg(concat_ws(':', ${op.id}, ${op.conflict}), ',' order by ${op.id})
      from ${changesetOps} as ${op}
      join ${annotationChangesets} as ${proposal} on ${proposal.id} = ${op.changesetId}
      where ${submitted} and ${op.status} = 'pending'
        ${imageId ? sql`and ${op.imageId} = ${imageId}` : sql``}),
    'scans',
    (select string_agg(concat_ws(':', ${member.changesetId}, ${member.imageId}), ',' order by ${member.changesetId}, ${member.imageId})
      from ${changesetImages} as ${member}
      join ${annotationChangesets} as ${proposal} on ${proposal.id} = ${member.changesetId}
      where ${submitted} and ${member.scanStatus} = 'pending'
        ${imageId ? sql`and ${member.imageId} = ${imageId}` : sql``})))`;
  // Nested so a single-table select keeps the aliases on these columns.
  return sql<string>`(${digest})`;
}

/** Pending operations in review order. */
export function pendingImageOps(ref: AnnotationRef, db: Executor) {
  return db
    .select({
      id: changesetOps.id,
      changesetId: annotationChangesets.id,
      changesetTitle: annotationChangesets.title,
      fullScan: sql<boolean>`${changesetImages.kind} = 'scan'`,
      op: changesetOps.op,
      delta: changesetOps.delta,
      conflict: changesetOps.conflict,
      createdAt: annotationChangesets.createdAt,
    })
    .from(changesetOps)
    .innerJoin(
      changesetImages,
      and(
        eq(changesetImages.changesetId, changesetOps.changesetId),
        eq(changesetImages.imageId, changesetOps.imageId),
      ),
    )
    .innerJoin(
      annotationChangesets,
      eq(annotationChangesets.id, changesetImages.changesetId),
    )
    .where(
      and(
        eq(changesetOps.imageId, ref.digest),
        eq(annotationChangesets.modelId, ref.modelId),
        eq(annotationChangesets.frozen, true),
        eq(changesetOps.status, "pending"),
      ),
    )
    .orderBy(
      asc(annotationChangesets.createdAt),
      asc(annotationChangesets.id),
      asc(changesetOps.position),
    );
}

/** Pending scans, newest first. */
export function pendingImageScans(ref: AnnotationRef, db: Executor) {
  const op = alias(changesetOps, "scan_op");
  return db
    .select({
      changesetId: annotationChangesets.id,
      baseRevisionId: changesetImages.baseRevisionId,
      intact: sql<boolean>`not exists (select 1 from ${changesetOps} as ${op}
        where ${op.changesetId} = ${changesetImages.changesetId}
          and ${op.imageId} = ${changesetImages.imageId} and ${op.status} <> 'pending')`,
    })
    .from(changesetImages)
    .innerJoin(
      annotationChangesets,
      eq(annotationChangesets.id, changesetImages.changesetId),
    )
    .where(
      and(
        eq(changesetImages.imageId, ref.digest),
        eq(annotationChangesets.modelId, ref.modelId),
        eq(annotationChangesets.frozen, true),
        eq(changesetImages.scanStatus, "pending"),
      ),
    )
    .orderBy(
      desc(annotationChangesets.createdAt),
      desc(annotationChangesets.id),
    );
}
