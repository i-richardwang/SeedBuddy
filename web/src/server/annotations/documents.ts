import { eq } from "drizzle-orm";

import {
  conflictsWithPending,
  diffBoxes,
  locationFlag,
  mayBeSameObject,
  type SemanticOp,
} from "../../domain/annotation/changesets";
import { AnnotationConflictError } from "../../domain/annotation/errors";
import {
  type AnnotationDocument,
  type AnnotationInstance,
  type AnnotationRef,
  annotationSchema,
} from "../../domain/annotation/schema";
import { assertInstanceClasses } from "../../domain/models/classes";
import { lockImage, requireStoredImage } from "../images/public";
import { type Executor, transaction } from "../infra/db/client";
import {
  pendingImageOps,
  pendingImageScans,
  pendingOutcome,
} from "../infra/db/pending-annotations";
import { changesetOps } from "../infra/db/schema";
import { requireModel } from "../models/public";
import { settleFullScans } from "./changesets";
import { refreshImagePendingConflicts } from "./conflicts";
import { canonical, revisionAt, writeRevision } from "./revisions";
import { scanProposal } from "./scan-proposal";

export async function annotationDocument(
  ref: AnnotationRef,
  instances: AnnotationInstance[],
  db: Executor,
) {
  const image = await requireStoredImage(ref.digest, db);
  const model = await requireModel(ref.modelId, db);
  const document = annotationSchema.parse({
    schemaVersion: 1,
    image: { digest: ref.digest, width: image.width, height: image.height },
    instances,
  });
  assertInstanceClasses(model.classes, document.instances, "Annotation");
  return document;
}

/** Edits under the image lock; explicit confirmation promotes a draft. */
export async function storeAnnotation(
  ref: AnnotationRef,
  instances: AnnotationInstance[],
  expectedRevisionId: string | null,
  actor = "workbench",
  complete = false,
  settleScanId?: string,
) {
  return transaction(async (db) => {
    await lockImage(ref.digest, db);
    const current = await canonical(ref, db);
    assertAnnotationRevision(current, expectedRevisionId);
    if (settleScanId) {
      const scan = (await pendingImageScans(ref, db)).find(
        (row) => row.changesetId === settleScanId,
      );
      if (!scan)
        throw new AnnotationConflictError("The AI scan is no longer pending");
      if (
        !(await scanProposal(
          ref,
          settleScanId,
          current?.document.instances ?? [],
          db,
        ))
      )
        throw new AnnotationConflictError(
          "The scan conflicts with the current annotation",
        );
    }
    const document = await annotationDocument(ref, instances, db);
    const diff = diffBoxes(
      current?.document.instances ?? [],
      document.instances,
    );
    const revision = await writeRevision(
      db,
      ref,
      current,
      document,
      diff,
      { actor, source: "human" },
      Boolean(complete || (!settleScanId && current?.complete)),
    );
    if (complete) await settleFullScans(ref, actor, db);
    else if (settleScanId)
      await settleFullScans(ref, actor, db, { only: settleScanId });
    await settleEditedSuggestions(ref, diff, actor, db);
    await refreshImagePendingConflicts(ref, db);
    const { remaining, hasPendingScan } = await pendingOutcome(ref, db);
    return {
      status: "saved" as const,
      revisionId: revision.revisionId,
      remaining,
      hasPendingScan,
    };
  });
}

/** Canvas changes supersede the patch proposals they resolve. */
export async function settleEditedSuggestions(
  ref: AnnotationRef,
  diff: SemanticOp[],
  actor: string,
  db: Executor,
) {
  const additions = diff.filter((op) => op.type === "add").map((op) => op.box);
  const touched = new Set(
    diff.flatMap((op) =>
      op.type === "add" ? [op.box.id] : "boxId" in op ? [op.boxId] : [],
    ),
  );
  if (!touched.size) return;
  for (const row of await pendingImageOps(ref, db)) {
    if (row.fullScan) continue;
    const suggestion = row.op;
    const matchesAddition = additions.some((box) =>
      suggestion.type === "add"
        ? mayBeSameObject(box, suggestion.box)
        : locationFlag(suggestion) &&
          conflictsWithPending({ before: [], after: [box] }, row),
    );
    if (
      row.delta.before.some((box) => touched.has(box.id)) ||
      (suggestion.type === "add" && touched.has(suggestion.box.id)) ||
      matchesAddition
    ) {
      await db
        .update(changesetOps)
        .set({ status: "rejected", decidedBy: actor, conflict: "superseded" })
        .where(eq(changesetOps.id, row.id));
    }
  }
}

export function assertAnnotationRevision(
  current: Awaited<ReturnType<typeof canonical>>,
  expectedRevisionId: string | null,
) {
  if ((current?.revisionId ?? null) !== expectedRevisionId)
    throw new AnnotationConflictError();
}

export async function restoreAnnotationRevision(
  ref: AnnotationRef,
  revisionId: string,
  expectedRevisionId: string | null,
  actor: string,
) {
  return transaction(async (db) => {
    await lockImage(ref.digest, db);
    const current = await canonical(ref, db);
    assertAnnotationRevision(current, expectedRevisionId);
    const past = await revisionAt(ref, revisionId, db);
    if (!past)
      throw new AnnotationConflictError(
        "Unknown revision for this image and model",
      );
    const document = await annotationDocument(ref, past.instances, db);
    const restored = await writeRevision(
      db,
      ref,
      current,
      document,
      diffBoxes(current?.document.instances ?? [], document.instances),
      { actor, source: "revert" },
      past.complete,
    );
    if (past.complete) await settleFullScans(ref, actor, db);
    await refreshImagePendingConflicts(ref, db);
    return restored.revisionId;
  });
}

/** Caller must hold each image lock and verify no annotations exist for these images. */
export async function insertImportedAnnotations(
  modelId: string,
  documents: readonly AnnotationDocument[],
  at: Date,
  db: Executor,
  actor = "corpus-import",
): Promise<void> {
  for (const document of documents) {
    const ref = { modelId, digest: document.image.digest };
    await writeRevision(
      db,
      ref,
      null,
      document,
      diffBoxes([], document.instances),
      { actor, source: "import" },
      true,
      at,
    );
    await settleFullScans(ref, actor, db);
    await refreshImagePendingConflicts(ref, db);
  }
}
