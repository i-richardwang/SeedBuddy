import { and, asc, eq, sql } from "drizzle-orm";

import {
  type BoxDelta,
  deltaFor,
  diffSweep,
  flagRegion,
  type ProposalKind,
  type SemanticOp,
} from "../../domain/annotation/changesets";
import type { AnnotationCommand } from "../../domain/annotation/decide";
import {
  type AnnotationInstance,
  type AnnotationRef,
  annotationSchema,
} from "../../domain/annotation/schema";
import { AnnotationRunConflictError } from "../../domain/annotation-runs/errors";
import type {
  AnnotationContent,
  AnnotationDefinition,
} from "../../domain/annotation-runs/schema";
import { owns, regions } from "../../domain/annotation-runs/tasks";
import { ValidationError } from "../../domain/errors";
import { assertInstanceClasses } from "../../domain/models/classes";
import { lockImage, requireStoredImage } from "../images/public";
import {
  type Executor,
  inTransaction,
  operationTime,
  queryBatches,
  single,
  transaction,
} from "../infra/db/client";
import {
  annotationChangesets,
  annotationRevisions,
  changesetImages,
  changesetOps,
} from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { requireModel } from "../models/public";
import { commitImageAnnotation } from "./commit";
import { revisionAt } from "./revisions";

export function refuse(message: string): never {
  throw new AnnotationRunConflictError(message);
}
export async function requireProposal(id: string, db: Executor, lock = false) {
  const query = db
    .select()
    .from(annotationChangesets)
    .where(eq(annotationChangesets.id, id));
  const [proposal] = await (lock ? query.for("no key update") : query);
  return proposal ?? refuse("Unknown changeset");
}
export async function createChangeset(
  modelId: string,
  title: string,
  actor: string,
) {
  return transaction(async (db) => {
    await requireModel(modelId, db);
    return single(
      await db
        .insert(annotationChangesets)
        .values({
          id: crypto.randomUUID(),
          title,
          modelId,
          actor,
          createdAt: await operationTime(db),
        })
        .returning(),
      "changeset",
    );
  });
}
export async function cancelChangeset(changesetId: string, actor: string) {
  await transaction(async (db) => {
    const proposal = await requireProposal(changesetId, db, true);
    if (proposal.actor !== actor || proposal.frozen)
      refuse("Only the author can cancel an open changeset");
    await db
      .delete(annotationChangesets)
      .where(eq(annotationChangesets.id, changesetId));
  });
}

async function observedBoxes(
  ref: AnnotationRef,
  baseRevisionId: string | null,
  db: Executor,
) {
  if (!baseRevisionId) return [];
  const revision = await revisionAt(ref, baseRevisionId, db);
  return (
    revision?.instances ??
    refuse("Unknown base revision for this image and model")
  );
}
class AnnotationInvalidError extends ValidationError {
  readonly code = "annotation_invalid";
}

async function recordOps(
  id: string,
  ref: AnnotationRef,
  baseRevisionId: string | null,
  base: AnnotationInstance[],
  ops: SemanticOp[],
  kind: ProposalKind,
  db: Executor,
) {
  const image = await requireStoredImage(ref.digest, db),
    model = await requireModel(ref.modelId, db);
  const rows = ops.map((op) => {
    const delta = deltaFor(op, base);
    const parsed = annotationSchema.safeParse({
      schemaVersion: 1,
      image: { digest: ref.digest, width: image.width, height: image.height },
      instances: delta.after,
    });
    if (!parsed.success) {
      throw new AnnotationInvalidError(
        parsed.error.issues
          .map((issue) =>
            issue.path.length
              ? `${issue.path.join(".")}: ${issue.message}`
              : issue.message,
          )
          .join("; "),
      );
    }
    assertInstanceClasses(model.classes, delta.after, "Changeset");
    const r = flagRegion(op);
    if (
      r &&
      (r.x < 0 ||
        r.y < 0 ||
        r.x >= image.width ||
        r.y >= image.height ||
        r.x + r.width > image.width ||
        r.y + r.height > image.height)
    )
      refuse("Flag outside image");
    return {
      id: crypto.randomUUID(),
      changesetId: id,
      imageId: ref.digest,
      op,
      delta,
    };
  });
  const [existing] = await db
    .select()
    .from(changesetImages)
    .where(
      and(
        eq(changesetImages.changesetId, id),
        eq(changesetImages.imageId, ref.digest),
      ),
    );
  if (existing && existing.baseRevisionId !== baseRevisionId)
    refuse("Use the same observed base for this image");
  if (existing && existing.kind !== kind)
    refuse("Use the same scan scope for this image");
  if (!existing)
    await db.insert(changesetImages).values({
      changesetId: id,
      imageId: ref.digest,
      baseRevisionId,
      kind,
      scanStatus: kind === "scan" ? "pending" : null,
    });
  // The proposal row is locked; replaying an identical append returns the original op IDs.
  const previous = existing
    ? await db
        .select({ id: changesetOps.id, op: changesetOps.op })
        .from(changesetOps)
        .where(
          and(
            eq(changesetOps.changesetId, id),
            eq(changesetOps.imageId, ref.digest),
          ),
        )
    : [];
  const ids = new Map(previous.map((row) => [documentDigest(row.op), row.id]));
  const fresh: typeof rows = [];
  const receipts = rows.map((row) => {
    const key = documentDigest(row.op),
      seen = ids.get(key);
    if (seen) return seen;
    fresh.push(row);
    ids.set(key, row.id);
    return row.id;
  });
  for (const batch of queryBatches(fresh))
    await db.insert(changesetOps).values(batch);
  return receipts;
}
export async function appendChanges(
  id: string,
  digest: string,
  baseRevisionId: string | null,
  ops: SemanticOp[],
  actor: string,
) {
  return transaction(async (db) => {
    const proposal = await requireProposal(id, db, true);
    if (proposal.actor !== actor || proposal.frozen)
      refuse("Changeset is not editable by this account");
    await lockImage(digest, db);
    const ref = { digest, modelId: proposal.modelId };
    return recordOps(
      id,
      ref,
      baseRevisionId,
      await observedBoxes(ref, baseRevisionId, db),
      ops,
      "patch",
      db,
    );
  });
}
/** Diffs against the base frozen at start within scanned tile cores, preserving boxes added concurrently. */
export async function recordSweep(
  id: string,
  modelId: string,
  actor: string,
  definition: AnnotationDefinition,
  result: AnnotationContent,
  db: Executor,
) {
  const ref = { modelId, digest: definition.image.digest };
  await lockImage(ref.digest, db);
  const baseRevisionId = definition.baseRevisionId;
  const base = await observedBoxes(ref, baseRevisionId, db);
  const scanned = regions(definition);
  const observed = (boxes: AnnotationInstance[]) =>
    boxes.filter((box) =>
      scanned.some((region) => owns(region.core, box.bbox)),
    );
  const ops = diffSweep(
    observed(base),
    observed(result.document.instances),
    result.uncertainIds,
  );
  if (definition.scope && !ops.length) return false;
  await db.insert(annotationChangesets).values({
    id,
    modelId,
    title: "",
    actor,
    createdAt: await operationTime(db),
  });
  await recordOps(
    id,
    ref,
    baseRevisionId,
    base,
    ops,
    definition.scope ? "patch" : "scan",
    db,
  );
  return true;
}

/** Locks every image of a proposal in digest order, then reads what reviewers left there. */
async function lockMembers(id: string, db: Executor) {
  const members = db
    .select()
    .from(changesetImages)
    .where(eq(changesetImages.changesetId, id))
    .orderBy(asc(changesetImages.imageId));
  for (const { imageId } of await members) await lockImage(imageId, db);
  return members.execute();
}

/** Freezes a draft without modifying any annotation. Idempotent once frozen. */
export async function submitChangeset(
  id: string,
  actor: string,
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
    const proposal = await requireProposal(id, db, true);
    if (proposal.actor !== actor) refuse("Only the author can submit");
    if (proposal.frozen) return;
    const members = await lockMembers(id, db);
    // A verified full scan with zero boxes still supplies a reviewable coverage decision.
    if (
      !members.length ||
      (!members.some((member) => member.kind === "scan") &&
        !(await db.$count(changesetOps, eq(changesetOps.changesetId, id))))
    )
      refuse(
        "Append at least one image and operation before submitting the changeset",
      );
    await db
      .update(annotationChangesets)
      .set({ frozen: true })
      .where(eq(annotationChangesets.id, id));
    for (const { imageId } of members)
      await commitImageAnnotation(
        { digest: imageId, modelId: proposal.modelId },
        { kind: "submitProposal", changesetId: id },
        { actor },
        db,
      );
  });
}

type Member = typeof changesetImages.$inferSelect;
type OpRow = typeof changesetOps.$inferSelect;

/**
 * The delta that undoes an applied operation. Null once any later revision touched its boxes,
 * even one that restored them.
 */
async function inverseOf(
  op: OpRow,
  ref: AnnotationRef,
  db: Executor,
): Promise<BoxDelta | null> {
  if (!op.appliedRevisionId || !op.appliedDelta) return null;
  const { before, after } = op.appliedDelta;
  const inverse = { before: after, after: before };
  const ids = [...new Set([...before, ...after].map((box) => box.id))];
  if (!ids.length) return inverse;
  const [later] = await db
    .select({ one: sql`1` })
    .from(annotationRevisions)
    .where(
      and(
        eq(annotationRevisions.modelId, ref.modelId),
        eq(annotationRevisions.imageId, ref.digest),
        sql`${annotationRevisions.sequence} > (select applied.sequence from ${annotationRevisions} as applied where applied.id = ${op.appliedRevisionId})`,
        sql`exists (
        select 1 from jsonb_array_elements((${annotationRevisions.delta}->'before') || (${annotationRevisions.delta}->'after')) as changed(box)
        where changed.box->>'id' in (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})
      )`,
      ),
    )
    .limit(1);
  return later ? null : inverse;
}

/** What reverting this member asks of its image, or null when it has nothing to revert. */
async function revertCommand(
  member: Member,
  applied: OpRow[],
  ref: AnnotationRef,
  db: Executor,
): Promise<AnnotationCommand | null> {
  const { changesetId, confirmedRevisionId } = member;
  if (member.kind === "patch") {
    if (!applied.length) return null;
    const ops = [];
    for (const op of applied)
      ops.push({ id: op.id, inverse: await inverseOf(op, ref, db) });
    return { kind: "revertPatches", changesetId, ops };
  }
  // A scan confirmed from an edited canvas belongs to the reviewer.
  if (!confirmedRevisionId) return null;
  const [confirmed] = await db
    .select({
      parentRevisionId: annotationRevisions.parentRevisionId,
      complete: annotationRevisions.beforeComplete,
    })
    .from(annotationRevisions)
    .where(eq(annotationRevisions.id, confirmedRevisionId));
  if (!confirmed) return refuse("Missing confirmed revision");
  const { parentRevisionId, complete } = confirmed;
  return {
    kind: "revertScan",
    changesetId,
    confirmedRevisionId,
    opIds: applied.map(({ id }) => id),
    before: {
      instances: await observedBoxes(ref, parentRevisionId, db),
      complete,
    },
  };
}

export async function revertChangeset(id: string, actor: string) {
  return transaction(async (db) => {
    const proposal = await requireProposal(id, db, true);
    if (!proposal.frozen) refuse("Submit the changeset first");
    const members = await lockMembers(id, db);
    const applied = await db
      .select()
      .from(changesetOps)
      .where(
        and(
          eq(changesetOps.changesetId, id),
          eq(changesetOps.status, "applied"),
        ),
      )
      .orderBy(asc(changesetOps.position));
    const outcome = {
      revertedImages: 0,
      skippedImages: 0,
      revertedOps: 0,
      skippedOps: 0,
    };
    for (const member of members) {
      if (member.kind === "scan" && member.scanStatus !== "confirmed") continue;
      const ref = { digest: member.imageId, modelId: proposal.modelId };
      const ops = applied.filter((op) => op.imageId === member.imageId);
      const command = await revertCommand(member, ops, ref, db);
      const decision =
        command && (await commitImageAnnotation(ref, command, { actor }, db));
      const settled = [...(decision?.ops.values() ?? [])];
      const reverted = settled.filter((op) => op.status === "reverted").length;
      outcome.revertedOps += reverted;
      outcome.skippedOps += settled.length - reverted;
      if (decision?.revision) outcome.revertedImages++;
      else if (member.kind === "scan" || ops.length) outcome.skippedImages++;
    }
    return outcome;
  });
}
