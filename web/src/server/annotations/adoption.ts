import { and, asc, eq, inArray } from "drizzle-orm";

import { applyDelta, diffBoxes } from "../../domain/annotation/changesets";
import type { AnnotationRef } from "../../domain/annotation/schema";
import { lockImage } from "../images/public";
import { type Executor, inTransaction, transaction } from "../infra/db/client";
import {
  annotationRevisions,
  annotationChangesets as batches,
  changesetImages,
  changesetOps,
} from "../infra/db/schema";
import { refuse, requireBatch, settleFullScans } from "./changesets";
import { refreshImagePendingConflicts } from "./conflicts";
import { annotationDocument } from "./documents";
import { inverseFor } from "./revert";
import { canonical, revisionAt, writeRevision } from "./revisions";

type Member = typeof changesetImages.$inferSelect;
type OpRow = typeof changesetOps.$inferSelect;

async function lockBatchImages(id: string, db: Executor) {
  const members = await db
    .select({
      imageId: changesetImages.imageId,
      scanStatus: changesetImages.scanStatus,
    })
    .from(changesetImages)
    .where(eq(changesetImages.changesetId, id))
    .orderBy(asc(changesetImages.imageId));
  for (const { imageId } of members) await lockImage(imageId, db);
  return members;
}

/** Freezes a draft without modifying canonical annotations. Idempotent once frozen. */
export async function submitChangeset(
  id: string,
  actor: string,
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
    const batch = await requireBatch(id, db, true);
    if (batch.actor !== actor) refuse("Only the author can submit");
    if (batch.frozen) return;
    const members = await lockBatchImages(id, db);
    // A verified full scan with zero boxes still supplies a reviewable coverage decision.
    if (
      !members.length ||
      (!members.some((member) => member.scanStatus === "pending") &&
        !(await db.$count(changesetOps, eq(changesetOps.changesetId, id))))
    )
      refuse(
        "Append at least one image and operation before submitting the changeset",
      );
    await db.update(batches).set({ frozen: true }).where(eq(batches.id, id));
    for (const { imageId, scanStatus } of members) {
      const ref = { digest: imageId, modelId: batch.modelId };
      if (scanStatus !== null)
        await settleFullScans(ref, actor, db, { exclude: id });
      await refreshImagePendingConflicts(ref, db);
    }
  });
}

type RevertOutcome = {
  revertedImages: number;
  skippedImages: number;
  revertedOps: number;
  skippedOps: number;
};

async function revertScan(
  ref: AnnotationRef,
  member: Member,
  actor: string,
  db: Executor,
) {
  const current = await canonical(ref, db);
  if (
    member.scanStatus !== "confirmed" ||
    !member.confirmedRevisionId ||
    current?.revisionId !== member.confirmedRevisionId
  )
    return false;
  const [head] = await db
    .select({
      parentRevisionId: annotationRevisions.parentRevisionId,
      beforeComplete: annotationRevisions.beforeComplete,
    })
    .from(annotationRevisions)
    .where(eq(annotationRevisions.id, current.revisionId));
  if (!head) refuse("Missing confirmed revision");
  const before = head.parentRevisionId
    ? await revisionAt(ref, head.parentRevisionId, db)
    : null;
  if (head.parentRevisionId && !before) refuse("Missing prior revision");
  const instances = before?.instances ?? [];
  await writeRevision(
    db,
    ref,
    current,
    { ...current.document, instances },
    diffBoxes(current.document.instances, instances),
    { actor, source: "revert", changesetId: member.changesetId },
    head.beforeComplete,
  );
  await db
    .update(changesetImages)
    .set({ scanStatus: "reverted" })
    .where(
      and(
        eq(changesetImages.changesetId, member.changesetId),
        eq(changesetImages.imageId, ref.digest),
      ),
    );
  return true;
}

async function revertPatches(
  ref: AnnotationRef,
  id: string,
  actor: string,
  ops: OpRow[],
  db: Executor,
) {
  const current = await canonical(ref, db);
  const original = current?.document.instances ?? [];
  let instances = original;
  const reverted: string[] = [];
  const blocked: string[] = [];
  for (const op of ops) {
    const inverse = await inverseFor(op, ref, db);
    const result =
      inverse &&
      !inverse.changed &&
      applyDelta(instances, inverse.delta, "human");
    if (!result || "conflict" in result) {
      blocked.push(op.id);
      continue;
    }
    instances = result.instances;
    reverted.push(op.id);
  }
  if (blocked.length)
    await db
      .update(changesetOps)
      .set({ conflict: "later-edit" })
      .where(inArray(changesetOps.id, blocked));
  if (reverted.length) {
    const document = current
      ? { ...current.document, instances }
      : await annotationDocument(ref, instances, db);
    await writeRevision(
      db,
      ref,
      current,
      document,
      diffBoxes(original, instances),
      { actor, source: "revert", changesetId: id },
      current?.complete ?? false,
    );
  }
  return { reverted, skipped: blocked.length };
}

export async function revertChangeset(
  id: string,
  actor: string,
): Promise<RevertOutcome> {
  return transaction(async (db) => {
    const batch = await requireBatch(id, db, true);
    if (!batch.frozen) refuse("Submit the changeset first");
    await lockBatchImages(id, db);
    const members = await db
      .select()
      .from(changesetImages)
      .where(eq(changesetImages.changesetId, id))
      .orderBy(asc(changesetImages.imageId));
    const rows = await db
      .select()
      .from(changesetOps)
      .where(
        and(
          eq(changesetOps.changesetId, id),
          eq(changesetOps.status, "applied"),
        ),
      )
      .orderBy(asc(changesetOps.imageId), asc(changesetOps.position));
    const byImage = new Map<string, OpRow[]>();
    for (const row of rows) {
      const ops = byImage.get(row.imageId) ?? [];
      ops.push(row);
      byImage.set(row.imageId, ops);
    }
    const outcome: RevertOutcome = {
      revertedImages: 0,
      skippedImages: 0,
      revertedOps: 0,
      skippedOps: 0,
    };
    for (const member of members) {
      const ref = { digest: member.imageId, modelId: batch.modelId };
      const applied = byImage.get(ref.digest) ?? [];
      let reverted: string[];
      if (member.scanStatus !== null) {
        if (member.scanStatus !== "confirmed") continue;
        if (!(await revertScan(ref, member, actor, db))) {
          outcome.skippedImages++;
          continue;
        }
        reverted = applied.map(({ id }) => id);
      } else {
        const patches = await revertPatches(ref, id, actor, applied, db);
        outcome.skippedOps += patches.skipped;
        if (!patches.reverted.length) {
          if (patches.skipped) outcome.skippedImages++;
          await refreshImagePendingConflicts(ref, db);
          continue;
        }
        reverted = patches.reverted;
      }
      if (reverted.length)
        await db
          .update(changesetOps)
          .set({ status: "reverted", decidedBy: actor, conflict: null })
          .where(inArray(changesetOps.id, reverted));
      outcome.revertedImages++;
      outcome.revertedOps += reverted.length;
      await refreshImagePendingConflicts(ref, db);
    }
    return outcome;
  });
}
