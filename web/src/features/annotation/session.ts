import { useBlocker, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useReducer } from "react";

import {
  openingOf,
  projectEditing,
  reduceEditing,
  startEditing,
} from "../../domain/annotation/editing";
import type { Review } from "../../domain/annotation/readings";
import type { AnnotationInstance } from "../../domain/annotation/schema";
import { businessFailureSchema } from "../../domain/errors";
import type { Model } from "../../domain/models/schema";
import { saveAnnotation } from "../../functions/review";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";

export type Standing =
  "edited" | "reviewed" | "draft" | "pending" | "detection" | "unread";

export type ImageSession = ReturnType<typeof useImageSession>;

function useLeaveGuard(dirty: boolean, saving: boolean) {
  const confirmDestructive = useConfirmDestructive();
  const shouldBlockLeave = useCallback(() => saving || dirty, [saving, dirty]);
  const blocker = useBlocker({
    shouldBlockFn: shouldBlockLeave,
    enableBeforeUnload: shouldBlockLeave,
    withResolver: true,
  });
  // Cancel blocked navigation without prompting while a save is in flight.
  useEffect(() => {
    if (blocker.status !== "blocked") return;
    if (saving) {
      blocker.reset();
      return;
    }
    return confirmDestructive({
      title: m.annotation_discard_confirm(),
      content: m.annotation_discard_description(),
      confirmLabel: m.annotation_discard(),
      failure: m.annotation_not_discarded(),
      onConfirm: blocker.proceed,
      onCancel: blocker.reset,
      invalidate: false,
    });
  }, [blocker, saving, confirmDestructive]);
}

/** The reviewer's draft on top of the served reading, and the saves that store it. */
export function useImageSession({
  review,
  model,
}: {
  review: Review;
  model: Model;
}) {
  const router = useRouter();
  const { run: runSave, busy: saveBusy } = useAsyncAction();
  const { run: runReload } = useAsyncAction();
  const served = useMemo(() => openingOf(review), [review]);
  const [state, dispatch] = useReducer(
    reduceEditing,
    model.classes[0]!,
    startEditing,
  );
  const draft = projectEditing(state, served);
  const { instances, selected, origin, dirty } = draft;
  useLeaveGuard(dirty, draft.saving !== null || saveBusy);

  const replaceInstances = (next: AnnotationInstance[]) =>
    dispatch({
      type: "change",
      served,
      change: { type: "replace", instances: next },
    });
  const select = (id: string | null) => dispatch({ type: "select", id });

  const save = async (confirming: boolean) => {
    if (draft.saving || saveBusy) return null;
    dispatch({ type: "submit", served, confirming });
    let stored = false;
    const { scan, expectedRevisionId } = draft;
    const result = await runSave(
      () =>
        saveAnnotation({
          data: {
            ref: review.ref,
            instances,
            expectedRevisionId,
            decision:
              confirming && scan
                ? { kind: "confirmScan", ...scan }
                : {
                    kind: "save",
                    complete: confirming,
                    settleScanId: scan?.changesetId,
                  },
          },
        }).catch((error: unknown) => {
          const failure = businessFailureSchema.safeParse(error);
          if (failure.success && failure.data.code === "annotation_conflict")
            return { status: "conflict" as const };
          throw error;
        }),
      m.annotation_not_saved(),
      {
        invalidate: false,
        onSuccess: async (value) => {
          if (value.status === "conflict") {
            dispatch({ type: "refused" });
            return;
          }
          stored = true;
          const { revisionId } = value;
          dispatch({ type: "stored", served, revisionId, instances });
          await runReload(
            () => router.invalidate(),
            m.annotation_not_reloaded(),
            { invalidate: false },
          );
        },
      },
    );
    if (!result.ok && !stored) dispatch({ type: "failed" });
    return result.ok && result.value.status === "saved" ? result.value : null;
  };

  const standing: Standing = dirty
    ? "edited"
    : origin === "review"
      ? review.complete
        ? "reviewed"
        : "draft"
      : (origin ?? (review.detection ? "detection" : "unread"));

  return {
    instances,
    dirty,
    standing,
    /** Which save is in flight. */
    saving: draft.saving,
    /** True while saving or refreshing after a save completes. */
    saveBusy,
    conflicted: draft.conflicted,
    scanOnCanvas: draft.scan !== null,
    activeClass: draft.activeClass,
    selectedId: selected?.id ?? null,
    boxClass: selected?.class ?? draft.activeClass,
    history: { canUndo: draft.canUndo, canRedo: draft.canRedo },
    /** Stores the canvas; resolves to null when nothing was stored. */
    save,
    discard: () => dispatch({ type: "discard" }),
    reload: () => {
      dispatch({ type: "discard" });
      void runReload(() => router.invalidate(), m.annotation_not_reloaded(), {
        invalidate: false,
      });
    },
    loadDetection: (boxes: AnnotationInstance[]) =>
      dispatch({
        type: "change",
        served,
        change: { type: "restart", origin: "detection", instances: boxes },
      }),
    replaceInstances,
    select,
    undo: () => dispatch({ type: "change", served, change: { type: "undo" } }),
    redo: () => dispatch({ type: "change", served, change: { type: "redo" } }),
    deleteSelected: () => {
      if (!selected) return;
      replaceInstances(instances.filter((box) => box.id !== selected.id));
      select(null);
    },
    changeClass: (name: string) => {
      dispatch({ type: "activeClass", name });
      if (!selected || selected.class === name) return;
      replaceInstances(
        instances.map((box) =>
          box.id === selected.id ? { ...box, class: name } : box,
        ),
      );
    },
  };
}
