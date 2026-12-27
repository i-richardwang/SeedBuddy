import { and, eq, inArray, sql } from "drizzle-orm";

import type { BoxDelta } from "../../domain/annotation/changesets";
import {
  type AnnotationCommand,
  type AnnotationDecision,
  decideImageAnnotation,
  type OpSettlement,
} from "../../domain/annotation/decide";
import { AnnotationConflictError } from "../../domain/annotation/errors";
import {
  type AnnotationRef,
  annotationSchema,
} from "../../domain/annotation/schema";
import { ValidationError } from "../../domain/errors";
import { lockImage, requireStoredImage } from "../images/public";
import { corpusSyncChanged } from "../infra/corpus-sync";
import { type Executor, queryBatches } from "../infra/db/client";
import { changesetImages, changesetOps } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { requireModel } from "../models/public";
import { pendingImageOps, pendingImageScans } from "./pending";
import { appendRevision, type Head, readHead } from "./revisions";

type OpUpdate = Partial<typeof changesetOps.$inferInsert>;

function settledColumns(
  settlement: Exclude<OpSettlement, { status: "applied" }>,
  actor: string,
): OpUpdate {
  if (settlement.status === "revert-refused")
    return { resolutionReason: settlement.reason };
  return {
    status: settlement.status,
    decidedBy: actor,
    conflict: null,
    resolutionReason:
      settlement.status === "rejected" ? settlement.reason : null,
  };
}

async function writeOps(
  { ops, conflicts }: AnnotationDecision,
  revisionId: string | null,
  actor: string,
  db: Executor,
) {
  const groups = new Map<string, { set: OpUpdate; ids: string[] }>();
  const applied: [string, BoxDelta][] = [];
  const update = (id: string, set: OpUpdate) => {
    const key = JSON.stringify(set);
    const group = groups.get(key) ?? { set, ids: [] };
    group.ids.push(id);
    groups.set(key, group);
  };
  for (const [id, settlement] of ops) {
    if (settlement.status === "applied") applied.push([id, settlement.delta]);
    else update(id, settledColumns(settlement, actor));
  }
  for (const [id, conflict] of conflicts) update(id, { conflict });
  for (const { set, ids } of groups.values())
    for (const batch of queryBatches(ids))
      await db
        .update(changesetOps)
        .set(set)
        .where(inArray(changesetOps.id, batch));
  for (const chunk of queryBatches(applied)) {
    await db
      .update(changesetOps)
      .set({
        status: "applied",
        decidedBy: actor,
        conflict: null,
        resolutionReason: null,
        appliedRevisionId: revisionId,
        appliedDelta: sql`${JSON.stringify(Object.fromEntries(chunk))}::jsonb -> ${changesetOps.id}::text`,
      })
      .where(
        inArray(
          changesetOps.id,
          chunk.map(([id]) => id),
        ),
      );
  }
}

async function writeScans(
  { scans, revision }: AnnotationDecision,
  ref: AnnotationRef,
  revisionId: string | null,
  db: Executor,
) {
  for (const [changesetId, scanStatus] of scans)
    await db
      .update(changesetImages)
      .set({
        scanStatus,
        // Only an as-is confirmation owns its revision and can be reverted as a whole.
        ...(scanStatus === "confirmed" && {
          confirmedRevisionId:
            revision?.changesetId === changesetId ? revisionId : null,
        }),
      })
      .where(
        and(
          eq(changesetImages.changesetId, changesetId),
          eq(changesetImages.imageId, ref.digest),
        ),
      );
}

class AnnotationInvalidError extends ValidationError {
  readonly code = "annotation_invalid";
}

interface CommitContext {
  actor: string;
  /** The head the actor saw. Omit it when the command itself states what must hold. */
  expectedRevisionId?: string | null;
  at?: Date;
}

/**
 * The only writer of an image's annotation and of the proposals submitted for it.
 * Takes the image lock, decides, and stores the revision, the settled scans and operations,
 * and the conflicts of whatever stays pending.
 */
export async function commitImageAnnotation(
  ref: AnnotationRef,
  command: AnnotationCommand,
  { actor, expectedRevisionId, at }: CommitContext,
  db: Executor,
): Promise<AnnotationDecision & { head: Head | null }> {
  await lockImage(ref.digest, db);
  const head = await readHead(ref, db);
  if (
    expectedRevisionId !== undefined &&
    (head?.revisionId ?? null) !== expectedRevisionId
  )
    throw new AnnotationConflictError();
  const decision = decideImageAnnotation(
    {
      head: head && {
        revisionId: head.revisionId,
        complete: head.complete,
        instances: head.document.instances,
      },
      classes: (await requireModel(ref.modelId, db)).classes,
      ops: await pendingImageOps(ref, db),
      scans: await pendingImageScans(ref, db),
    },
    command,
  );
  let next = head;
  if (decision.revision) {
    const { instances, ...revision } = decision.revision;
    const { width, height } = await requireStoredImage(ref.digest, db);
    const parsed = annotationSchema.safeParse({
      schemaVersion: 1,
      image: { digest: ref.digest, width, height },
      instances,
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
    const document = parsed.data;
    next = await appendRevision(
      ref,
      head,
      { ...revision, document, actor },
      db,
      at,
    );
    inferenceDemandChanged(db);
    if (revision.complete) corpusSyncChanged(db);
  }
  const revisionId = decision.revision && next ? next.revisionId : null;
  await writeOps(decision, revisionId, actor, db);
  await writeScans(decision, ref, revisionId, db);
  return { ...decision, head: next };
}
