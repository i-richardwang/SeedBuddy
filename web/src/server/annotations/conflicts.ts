import { inArray } from "drizzle-orm";

import {
  applyDelta,
  conflictsWithPending,
  locationFlag,
} from "../../domain/annotation/changesets";
import type {
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import type { Executor } from "../infra/db/client";
import { pendingImageOps } from "../infra/db/pending-annotations";
import { changesetOps } from "../infra/db/schema";
import { requireModel } from "../models/public";
import { canonical } from "./revisions";

type PendingOp = Awaited<ReturnType<typeof pendingImageOps>>[number];

export function pendingConflict(
  row: PendingOp,
  instances: AnnotationInstance[],
  classes: readonly string[],
  pending: readonly PendingOp[],
) {
  if (locationFlag(row.op)) return null;
  if (
    pending.some(
      (other) =>
        other.id !== row.id &&
        !(
          row.fullScan &&
          other.fullScan &&
          row.changesetId === other.changesetId
        ) &&
        conflictsWithPending(row.delta, other),
    )
  )
    return "pending-overlap";
  if (!row.delta.after.every((box) => classes.includes(box.class)))
    return "class-unavailable";
  const result = applyDelta(instances, row.delta, "protected");
  return "conflict" in result ? result.conflict : null;
}

/** Caller holds the image lock. Conflicts always reflect the entire frozen queue. */
export async function refreshImagePendingConflicts(
  ref: AnnotationRef,
  db: Executor,
) {
  const pending = await pendingImageOps(ref, db);
  if (!pending.length) return;
  const current = await canonical(ref, db);
  const { classes } = await requireModel(ref.modelId, db);
  const updates = new Map<string | null, string[]>();
  for (const row of pending) {
    const conflict = pendingConflict(
      row,
      current?.document.instances ?? [],
      classes,
      pending,
    );
    if (conflict === row.conflict) continue;
    const ids = updates.get(conflict) ?? [];
    ids.push(row.id);
    updates.set(conflict, ids);
  }
  for (const [conflict, ids] of updates)
    await db
      .update(changesetOps)
      .set({ conflict })
      .where(inArray(changesetOps.id, ids));
}
