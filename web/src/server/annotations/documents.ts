import { AnnotationConflictError } from "../../domain/annotation/errors";
import type { AnnotationSave } from "../../domain/annotation/requests";
import type {
  AnnotationDocument,
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import { type Executor, transaction } from "../infra/db/client";
import { commitImageAnnotation } from "./commit";
import { revisionAt } from "./revisions";

/** Stores the reviewer’s canvas and settles any scan it was drawn from. */
export async function storeAnnotation(
  ref: AnnotationRef,
  instances: AnnotationInstance[],
  expectedRevisionId: string | null,
  actor = "workbench",
  decision: AnnotationSave["decision"] = { kind: "save", complete: false },
) {
  const { head, outcome } = await transaction((db) =>
    commitImageAnnotation(
      ref,
      { ...decision, instances },
      { actor, expectedRevisionId },
      db,
    ),
  );
  return {
    status: "saved" as const,
    revisionId: head!.revisionId,
    remaining: outcome.remaining,
    hasPendingScan: outcome.hasPendingScan,
  };
}

export async function restoreAnnotationRevision(
  ref: AnnotationRef,
  revisionId: string,
  expectedRevisionId: string | null,
  actor: string,
) {
  return transaction(async (db) => {
    const past = await revisionAt(ref, revisionId, db);
    if (!past)
      throw new AnnotationConflictError(
        "Unknown revision for this image and model",
      );
    const { head } = await commitImageAnnotation(
      ref,
      { kind: "restore", ...past },
      { actor, expectedRevisionId },
      db,
    );
    return head!.revisionId;
  });
}

/** Imports confirmed annotations for images that have none. */
export async function insertImportedAnnotations(
  modelId: string,
  documents: readonly AnnotationDocument[],
  at: Date,
  db: Executor,
  actor = "corpus-import",
): Promise<void> {
  for (const { image, instances } of documents)
    await commitImageAnnotation(
      { modelId, digest: image.digest },
      { kind: "import", instances },
      { actor, expectedRevisionId: null, at },
      db,
    );
}
