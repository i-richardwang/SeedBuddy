import { AnnotationConflictError } from "../../domain/annotation/errors";
import type {
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import {
  type Executor,
  inTransaction,
  snapshot,
  transaction,
} from "../infra/db/client";
import { pendingImageDigests } from "./changeset-queries";
import { commitImageAnnotation } from "./commit";

type ImageDecision = {
  ids: string[];
  scope: "focused" | "bulk";
  expectedRevisionId: string | null;
} & ({ kind: "apply"; reclassify?: string } | { kind: "reject" });

export async function decideImageSuggestions(
  ref: AnnotationRef,
  actor: string,
  decision: ImageDecision,
  executor?: Executor,
) {
  const { ids, scope, expectedRevisionId } = decision;
  const reclassify =
    decision.kind === "apply" ? decision.reclassify : undefined;
  if (
    !ids.length ||
    new Set(ids).size !== ids.length ||
    (scope === "focused" && ids.length !== 1) ||
    (reclassify && scope !== "focused")
  )
    throw new AnnotationConflictError("Select the exact suggestions to review");
  const { ops, outcome } = await inTransaction(executor, (db) =>
    commitImageAnnotation(
      ref,
      decision.kind === "apply"
        ? { kind: "applySuggestions", ids, scope, reclassify }
        : { kind: "rejectSuggestions", ids },
      { actor, expectedRevisionId },
      db,
    ),
  );
  return {
    appliedCount: decision.kind === "apply" ? ops.size : 0,
    skippedCount: ids.length - ops.size,
    ...outcome,
  };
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
  const { changesetId, opIds, instances, expectedRevisionId } = input;
  const { head, outcome } = await transaction((db) =>
    commitImageAnnotation(
      ref,
      { kind: "confirmScan", changesetId, opIds, instances },
      { actor, expectedRevisionId },
      db,
    ),
  );
  return { revisionId: head!.revisionId, ...outcome };
}

export async function rejectImageScan(
  ref: AnnotationRef,
  changesetId: string,
  expectedRevisionId: string | null,
  actor: string,
) {
  const { outcome } = await transaction((db) =>
    commitImageAnnotation(
      ref,
      { kind: "rejectScan", changesetId },
      { actor, expectedRevisionId },
      db,
    ),
  );
  return outcome;
}

/** Confirms a clear scan first, then applies the clear suggestions it leaves behind. */
export async function adoptClearImageSuggestions(
  ref: AnnotationRef,
  actor: string,
) {
  return transaction(async (db) => {
    const adopt = () =>
      commitImageAnnotation(ref, { kind: "adoptClear" }, { actor }, db);
    const scan = await adopt();
    const { ops, outcome } = scan.scans.size ? await adopt() : scan;
    // An empty scan confirms the image without an operation of its own.
    const confirmed = scan.scans.size ? scan.ops.size || 1 : 0;
    return {
      ...outcome,
      accepted: confirmed + ops.size,
      skipped: outcome.hasPendingScan ? 1 : outcome.remaining,
    };
  });
}

export async function adoptClearSuggestions(modelId: string, actor: string) {
  const queue = await snapshot((db) => pendingImageDigests(modelId, db));
  const counts = { accepted: 0, skipped: 0 };
  for (const digest of queue) {
    const { accepted, skipped } = await adoptClearImageSuggestions(
      { modelId, digest },
      actor,
    );
    counts.accepted += accepted;
    counts.skipped += skipped;
  }
  return counts;
}
