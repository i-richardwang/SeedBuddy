import { and, eq, inArray, sql } from "drizzle-orm";

import {
  applyDelta,
  type BoxDelta,
  deltaFor,
  diffBoxes,
  locationFlag,
  projectScan,
  reclassifyOperation,
  type SemanticOp,
} from "../../domain/annotation/changesets";
import { AnnotationConflictError } from "../../domain/annotation/errors";
import type {
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import { lockImage } from "../images/public";
import { type Executor, inTransaction, transaction } from "../infra/db/client";
import {
  pendingImageOps,
  pendingImageScans,
  pendingOutcome,
} from "../infra/db/pending-annotations";
import { changesetImages, changesetOps } from "../infra/db/schema";
import { requireModel } from "../models/public";
import { settleFullScans } from "./changesets";
import { pendingConflict, refreshImagePendingConflicts } from "./conflicts";
import {
  annotationDocument,
  assertAnnotationRevision,
  settleEditedSuggestions,
} from "./documents";
import { canonical, writeRevision } from "./revisions";
import { scanProposal, scanRows } from "./scan-proposal";

type ImageDecision = {
  ids: string[];
  scope: "focused" | "bulk";
  expectedRevisionId: string | null;
} & ({ kind: "apply"; reclassify?: string } | { kind: "reject" });
type PendingOp = Awaited<ReturnType<typeof pendingImageOps>>[number];
type Current = Awaited<ReturnType<typeof canonical>>;
type Scan = Awaited<ReturnType<typeof pendingImageScans>>[number];
type ScanOp = typeof changesetOps.$inferSelect;

async function markApplied(
  applied: readonly { id: string; delta: BoxDelta }[],
  revisionId: string,
  actor: string,
  db: Executor,
) {
  for (let offset = 0; offset < applied.length; offset += 500) {
    const chunk = applied.slice(offset, offset + 500);
    const deltas = Object.fromEntries(
      chunk.map(({ id, delta }) => [id, delta]),
    );
    await db
      .update(changesetOps)
      .set({
        status: "applied",
        decidedBy: actor,
        conflict: null,
        appliedRevisionId: revisionId,
        appliedDelta: sql`${JSON.stringify(deltas)}::jsonb -> ${changesetOps.id}::text`,
      })
      .where(
        inArray(
          changesetOps.id,
          chunk.map(({ id }) => id),
        ),
      );
  }
}

async function applyPatches(
  ref: AnnotationRef,
  current: Current,
  pending: PendingOp[],
  selected: PendingOp[],
  actor: string,
  db: Executor,
  mode: "protected" | "human",
  reclassify?: string,
) {
  if (!selected.length) return 0;
  const { classes } = await requireModel(ref.modelId, db);
  const original = current?.document.instances ?? [];
  let instances = original;
  const applied: {
    id: string;
    delta: BoxDelta;
    op: SemanticOp;
    changesetId: string;
  }[] = [];
  for (const row of selected) {
    const conflict = pendingConflict(row, original, classes, pending);
    if (conflict && !(mode === "human" && conflict === "site-occupied"))
      continue;
    if (locationFlag(row.op) && mode === "protected") continue;
    const op = reclassify ? reclassifyOperation(row.op, reclassify) : row.op;
    const delta = reclassify ? deltaFor(op, row.delta.before) : row.delta;
    if (!delta.after.every((box) => classes.includes(box.class))) continue;
    const result = applyDelta(instances, delta, mode);
    if ("conflict" in result) continue;
    const appliedDelta = op.type === "flag" ? { before: [], after: [] } : delta;
    if (op.type !== "flag") instances = result.instances;
    applied.push({
      id: row.id,
      delta: appliedDelta,
      op,
      changesetId: row.changesetId,
    });
  }
  if (!applied.length) return 0;
  const document = await annotationDocument(ref, instances, db);
  const batches = new Set(applied.map((row) => row.changesetId));
  const revision = await writeRevision(
    db,
    ref,
    current,
    document,
    applied.map((row) => row.op),
    {
      actor,
      source: "human",
      changesetId: batches.size === 1 ? applied[0]!.changesetId : null,
    },
    current?.complete ?? false,
  );
  await markApplied(applied, revision.revisionId, actor, db);
  return applied.length;
}

export async function decideImageSuggestions(
  ref: AnnotationRef,
  actor: string,
  decision: ImageDecision,
  executor?: Executor,
) {
  const ids = new Set(decision.ids);
  if (
    !ids.size ||
    ids.size !== decision.ids.length ||
    (decision.scope === "focused" && ids.size !== 1) ||
    (decision.kind === "apply" &&
      decision.reclassify &&
      decision.scope !== "focused")
  )
    throw new AnnotationConflictError("Select the exact suggestions to review");
  return inTransaction(executor, async (db) => {
    await lockImage(ref.digest, db);
    const current = await canonical(ref, db);
    assertAnnotationRevision(current, decision.expectedRevisionId);
    const pending = await pendingImageOps(ref, db);
    const selected = pending.filter((row) => ids.has(row.id) && !row.fullScan);
    let appliedCount = 0;
    let decidedCount = selected.length;
    if (decision.kind === "apply") {
      appliedCount = await applyPatches(
        ref,
        current,
        pending,
        selected,
        actor,
        db,
        decision.scope === "focused" ? "human" : "protected",
        decision.reclassify,
      );
      decidedCount = appliedCount;
    } else if (selected.length) {
      await db
        .update(changesetOps)
        .set({ status: "rejected", decidedBy: actor, conflict: null })
        .where(
          inArray(
            changesetOps.id,
            selected.map(({ id }) => id),
          ),
        );
    }
    await refreshImagePendingConflicts(ref, db);
    return {
      appliedCount,
      skippedCount: ids.size - decidedCount,
      ...(await pendingOutcome(ref, db)),
    };
  });
}

function scanMember(ref: AnnotationRef, changesetId: string) {
  return and(
    eq(changesetImages.changesetId, changesetId),
    eq(changesetImages.imageId, ref.digest),
  );
}

async function commitScan(
  ref: AnnotationRef,
  current: Current,
  scan: Scan,
  rows: ScanOp[],
  instances: AnnotationInstance[],
  proposal: AnnotationInstance[],
  actor: string,
  db: Executor,
) {
  const document = await annotationDocument(ref, instances, db);
  const edits = diffBoxes(proposal, document.instances);
  const asIs =
    edits.length === 0 && rows.every(({ status }) => status === "pending");
  const revision = await writeRevision(
    db,
    ref,
    current,
    document,
    diffBoxes(current?.document.instances ?? [], document.instances),
    { actor, source: "human", changesetId: asIs ? scan.changesetId : null },
    true,
  );
  const finalBoxes = new Map(document.instances.map((box) => [box.id, box]));
  const applied: { id: string; delta: BoxDelta }[] = [];
  const superseded: string[] = [];
  for (const row of rows) {
    if (row.status !== "pending") continue;
    if (asIs) {
      applied.push(row);
      continue;
    }
    const { before, after } = row.delta;
    const surviving = after.flatMap((box) => finalBoxes.get(box.id) ?? []);
    const restoredSource = before.some(
      (box) =>
        finalBoxes.has(box.id) && !after.some((next) => next.id === box.id),
    );
    if ((after.length && !surviving.length) || restoredSource)
      superseded.push(row.id);
    else applied.push({ id: row.id, delta: { before, after: surviving } });
  }
  await markApplied(applied, revision.revisionId, actor, db);
  if (superseded.length)
    await db
      .update(changesetOps)
      .set({ status: "rejected", conflict: "superseded", decidedBy: actor })
      .where(inArray(changesetOps.id, superseded));
  await db
    .update(changesetImages)
    .set({
      scanStatus: "confirmed",
      confirmedRevisionId: asIs ? revision.revisionId : null,
    })
    .where(scanMember(ref, scan.changesetId));
  if (!asIs) await settleEditedSuggestions(ref, edits, actor, db);
  return revision.revisionId;
}

export async function confirmImageScan(
  ref: AnnotationRef,
  actor: string,
  input: {
    changesetId: string;
    opIds: string[];
    instances: AnnotationInstance[];
    expectedRevisionId: string | null;
  },
) {
  return transaction(async (db) => {
    await lockImage(ref.digest, db);
    const current = await canonical(ref, db);
    assertAnnotationRevision(current, input.expectedRevisionId);
    const scan = (await pendingImageScans(ref, db)).find(
      ({ changesetId }) => changesetId === input.changesetId,
    );
    if (!scan)
      throw new AnnotationConflictError("The AI scan is no longer pending");
    const rows = await scanRows(ref, scan.changesetId, db);
    const pending = rows.filter(({ status }) => status === "pending");
    const observed = new Set(input.opIds);
    if (
      pending.length !== input.opIds.length ||
      pending.some(({ id }) => !observed.has(id))
    )
      throw new AnnotationConflictError(
        "The AI suggestions changed. Refresh the image and review again.",
      );
    const proposal = await scanProposal(
      ref,
      scan.changesetId,
      current?.document.instances ?? [],
      db,
      rows,
    );
    if (!proposal)
      throw new AnnotationConflictError(
        "The scan conflicts with the current annotation",
      );
    const revisionId = await commitScan(
      ref,
      current,
      scan,
      rows,
      input.instances,
      proposal,
      actor,
      db,
    );
    await settleFullScans(ref, actor, db, { exclude: scan.changesetId });
    await refreshImagePendingConflicts(ref, db);
    return { revisionId, ...(await pendingOutcome(ref, db)) };
  });
}

export async function rejectImageScan(
  ref: AnnotationRef,
  changesetId: string,
  expectedRevisionId: string | null,
  actor: string,
) {
  return transaction(async (db) => {
    await lockImage(ref.digest, db);
    assertAnnotationRevision(await canonical(ref, db), expectedRevisionId);
    const scans = await pendingImageScans(ref, db);
    if (!scans.some((scan) => scan.changesetId === changesetId))
      throw new AnnotationConflictError("The AI scan is no longer pending");
    await db
      .update(changesetImages)
      .set({ scanStatus: "rejected" })
      .where(scanMember(ref, changesetId));
    await db
      .update(changesetOps)
      .set({ status: "rejected", decidedBy: actor, conflict: null })
      .where(
        and(
          eq(changesetOps.changesetId, changesetId),
          eq(changesetOps.imageId, ref.digest),
          eq(changesetOps.status, "pending"),
        ),
      );
    await refreshImagePendingConflicts(ref, db);
    return pendingOutcome(ref, db);
  });
}

export async function adoptClearImageSuggestions(
  ref: AnnotationRef,
  actor: string,
) {
  return transaction(async (db) => {
    await lockImage(ref.digest, db);
    let current = await canonical(ref, db);
    let pending = await pendingImageOps(ref, db);
    let accepted = 0;
    const [scan] = await pendingImageScans(ref, db);
    const { classes } = await requireModel(ref.modelId, db);
    const clear = (row: PendingOp) =>
      !row.op.uncertain &&
      row.op.type !== "flag" &&
      !pendingConflict(
        row,
        current?.document.instances ?? [],
        classes,
        pending,
      );
    if (
      scan &&
      !current?.complete &&
      !current?.document.instances.length &&
      (current?.revisionId ?? null) === scan.baseRevisionId
    ) {
      const rows = await scanRows(ref, scan.changesetId, db);
      const ids = new Set(
        pending
          .filter((row) => row.changesetId === scan.changesetId && clear(row))
          .map(({ id }) => id),
      );
      if (rows.every(({ id }) => ids.has(id))) {
        const instances = projectScan(
          [],
          rows.map(({ delta }) => delta),
          "human",
        );
        if (instances) {
          await commitScan(
            ref,
            current,
            scan,
            rows,
            instances,
            instances,
            actor,
            db,
          );
          accepted += rows.length || 1;
          current = await canonical(ref, db);
          pending = await pendingImageOps(ref, db);
        }
      }
    }
    if (scan && !accepted)
      return { ...(await pendingOutcome(ref, db)), accepted, skipped: 1 };
    accepted += await applyPatches(
      ref,
      current,
      pending,
      pending.filter((row) => !row.fullScan && clear(row)),
      actor,
      db,
      "protected",
    );
    await refreshImagePendingConflicts(ref, db);
    const outcome = await pendingOutcome(ref, db);
    return {
      ...outcome,
      accepted,
      skipped: outcome.remaining || Number(outcome.hasPendingScan),
    };
  });
}
