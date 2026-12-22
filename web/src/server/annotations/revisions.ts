import { and, desc, eq, sql } from "drizzle-orm";

import {
  deltaFor,
  diffBoxes,
  type SemanticOp,
} from "../../domain/annotation/changesets";
import type {
  AnnotationDocument,
  AnnotationRef,
} from "../../domain/annotation/schema";
import { type Executor, operationTime, single } from "../infra/db/client";
import {
  annotationChangesets,
  annotationHeads,
  annotationRevisions,
  annotations,
  users,
} from "../infra/db/schema";

type Head = typeof annotationHeads.$inferSelect;
export async function canonical(
  ref: AnnotationRef,
  db: Executor,
): Promise<Head | null> {
  const [row] = await db
    .select()
    .from(annotationHeads)
    .where(
      and(
        eq(annotationHeads.imageId, ref.digest),
        eq(annotationHeads.modelId, ref.modelId),
      ),
    );
  return row ?? null;
}
type Revision = typeof annotationRevisions.$inferInsert;
type Provenance = Pick<Revision, "actor" | "source" | "changesetId">;

/** Caller must hold the image lock. Compound operations record all deltas in a single revision. */
export async function writeRevision(
  db: Executor,
  ref: AnnotationRef,
  current: Head | null,
  document: AnnotationDocument,
  ops: SemanticOp[],
  provenance: Provenance,
  complete: boolean,
  at?: Date,
): Promise<Head> {
  const before = current?.document.instances ?? [];
  const deltas = diffBoxes(before, document.instances).map((op) =>
    deltaFor(op, before),
  );
  const { digest: imageId, modelId } = ref;
  const revision = single(
    await db
      .insert(annotationRevisions)
      .values({
        id: crypto.randomUUID(),
        beforeComplete: current?.complete ?? false,
        complete,
        parentRevisionId: current?.revisionId,
        imageId,
        modelId,
        ...provenance,
        ops,
        delta: {
          before: deltas.flatMap((d) => d.before),
          after: deltas.flatMap((d) => d.after),
        },
        document,
        createdAt: at ?? (await operationTime(db)),
      })
      .returning(),
    "annotation_revisions",
  );
  await db
    .insert(annotations)
    .values({ imageId, modelId, revisionId: revision.id })
    .onConflictDoUpdate({
      target: [annotations.imageId, annotations.modelId],
      set: { revisionId: revision.id },
    });
  return {
    imageId,
    modelId,
    revisionId: revision.id,
    complete: revision.complete,
    document: revision.document,
    tally: revision.tally,
  };
}

function revisionSubject(ref: AnnotationRef) {
  return and(
    eq(annotationRevisions.imageId, ref.digest),
    eq(annotationRevisions.modelId, ref.modelId),
  );
}

export async function revisionAt(
  ref: AnnotationRef,
  revisionId: string,
  db: Executor,
) {
  const [revision] = await db
    .select({
      complete: annotationRevisions.complete,
      document: annotationRevisions.document,
    })
    .from(annotationRevisions)
    .where(and(revisionSubject(ref), eq(annotationRevisions.id, revisionId)));
  return (
    revision && {
      complete: revision.complete,
      instances: revision.document.instances,
    }
  );
}

export async function listAnnotationRevisions(
  ref: AnnotationRef,
  db: Executor,
) {
  const rows = await db
    .select({
      id: annotationRevisions.id,
      sequence: annotationRevisions.sequence,
      source: annotationRevisions.source,
      actorName: users.name,
      complete: annotationRevisions.complete,
      changesetId: annotationRevisions.changesetId,
      changesetTitle: annotationChangesets.title,
      createdAt: annotationRevisions.createdAt,
      delta: annotationRevisions.delta,
      boxCount:
        sql<number>`jsonb_array_length(${annotationRevisions.document}->'instances')`.mapWith(
          Number,
        ),
    })
    .from(annotationRevisions)
    .leftJoin(users, eq(users.id, annotationRevisions.actor))
    .leftJoin(
      annotationChangesets,
      eq(annotationChangesets.id, annotationRevisions.changesetId),
    )
    .where(revisionSubject(ref))
    .orderBy(desc(annotationRevisions.sequence));
  return rows.map(({ delta, ...item }) => {
    const before = new Set(delta.before.map((box) => box.id));
    const updatedCount = delta.after.filter((box) => before.has(box.id)).length;
    return {
      ...item,
      createdAt: item.createdAt.toISOString(),
      addedCount: delta.after.length - updatedCount,
      updatedCount,
      removedCount: delta.before.length - updatedCount,
    };
  });
}
