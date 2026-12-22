import { type Review, sourceInstances } from "../../domain/annotation/readings";
import type { WorkbenchView } from "../../domain/annotation/workbench";
import { rejectScan } from "../../functions/changesets";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { confirmModal } from "../../ui/kit/Modal";
import type { ImageSession } from "./session";

export type ImageDecisions = ReturnType<typeof useImageDecisions>;

export const rejectScanLabel = (scan: { initial: boolean }) =>
  scan.initial ? m.ai_reject_scan() : m.ai_reject_redraw();

/** The decisions that concern the image as a whole. */
export function useImageDecisions({
  review,
  session,
  view,
  onSettled,
  onRejected,
}: {
  review: Review;
  session: ImageSession;
  view: WorkbenchView;
  /** Leaves an image that has nothing left to decide. */
  onSettled?: () => unknown;
  onRejected: () => void;
}) {
  const confirmDestructive = useConfirmDestructive();
  const { pendingScan: scan } = review;

  const confirm = async () => {
    const result = await session.save(true);
    if (result && !result.remaining && !result.hasPendingScan)
      await onSettled?.();
  };

  const saveDraft = () => {
    if (!session.scanOnCanvas) {
      void session.save(false);
      return;
    }
    confirmModal({
      title: m.annotation_save_draft(),
      content: m.ai_scan_draft_conversion(),
      okText: m.annotation_save_draft(),
      onOk: async () => {
        await session.save(false);
      },
    });
  };

  const discardEdits = () =>
    confirmDestructive({
      title: m.annotation_discard_confirm(),
      content: m.annotation_discard_description(),
      confirmLabel: m.annotation_discard(),
      failure: m.annotation_not_discarded(),
      onConfirm: session.discard,
      invalidate: false,
    });

  const rejectWholeScan = () => {
    if (!scan) return;
    confirmDestructive({
      title: rejectScanLabel(scan),
      content: session.dirty
        ? m.annotation_discard_description()
        : m.ai_reject_scan_description(),
      confirmLabel: rejectScanLabel(scan),
      failure: m.ai_decision_failed(),
      onConfirm: async () => {
        const result = await rejectScan({
          data: {
            ref: review.ref,
            changesetId: scan.changesetId,
            expectedRevisionId: review.revisionId,
          },
        });
        session.discard();
        onRejected();
        if (!result.remaining && !result.hasPendingScan) await onSettled?.();
      },
    });
  };

  const loadDetection = () => {
    const detections = sourceInstances(review, "detection");
    if (!view.ready || !view.editable || !detections) return;
    if (!review.annotation && !scan && !session.dirty) {
      session.loadDetection(detections);
      return;
    }
    confirmDestructive({
      title: m.annotation_load_detection(),
      content: m.annotation_load_detection_description(),
      confirmLabel: m.annotation_load_detection(),
      failure: m.annotation_not_saved(),
      onConfirm: () => session.loadDetection(detections),
      invalidate: false,
    });
  };

  return {
    confirm,
    saveDraft,
    discardEdits,
    rejectScan: rejectWholeScan,
    loadDetection,
  };
}
