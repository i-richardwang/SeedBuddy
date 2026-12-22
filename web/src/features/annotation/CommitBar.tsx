import { Ban, History, Save, Undo2 } from "lucide-react";

import type { Review } from "../../domain/annotation/readings";
import type { WorkbenchView } from "../../domain/annotation/workbench";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Button } from "../../ui/kit/Button";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { useIsCompact } from "../../ui/kit/mediaQuery";
import { Tooltip } from "../../ui/kit/Tooltip";
import { ShellActions } from "../../ui/shell/Shell";
import { type ImageDecisions, rejectScanLabel } from "./decisions";
import { useSaveKey, useWorkbenchKeys } from "./keys";
import type { ImageSession } from "./session";
import type { ImageWorkbenchContext } from "./types";

function confirmLabel(scanOnCanvas: boolean, leaves: boolean) {
  if (!scanOnCanvas) return m.annotation_save_confirm();
  return leaves ? m.ai_confirm_next() : m.ai_adopt_confirm();
}

/** The header actions that store or leave the image, and their shortcuts. */
export function CommitBar({
  review,
  session,
  view,
  decisions,
  busy,
  context,
  onNext,
  onHistory,
}: {
  review: Review;
  session: ImageSession;
  view: WorkbenchView;
  decisions: ImageDecisions;
  busy: boolean;
  context: ImageWorkbenchContext;
  onNext?: () => unknown;
  onHistory: () => void;
}) {
  const compact = useIsCompact();
  const { commit, mode } = view;
  const { pendingScan: scan } = review;
  const leaves =
    !!context.queue &&
    !!onNext &&
    review.pendingAi.every((row) => row.fullScan);
  const primary =
    commit.next === "confirm"
      ? {
          run: decisions.confirm,
          label: confirmLabel(session.scanOnCanvas, leaves),
          loading: session.saving === "confirm",
        }
      : commit.next === "save"
        ? {
            run: decisions.saveDraft,
            label: m.save_action(),
            loading: session.saving === "draft",
          }
        : commit.next === "advance" && onNext
          ? {
              run: onNext,
              label: m.annotation_next_unreviewed(),
              loading: false,
            }
          : null;

  useWorkbenchKeys({
    Enter:
      commit.enabled && !view.focusedId && commit.next !== "save"
        ? primary?.run
        : undefined,
  });
  useSaveKey(
    commit.enabled && commit.storable ? decisions.saveDraft : undefined,
  );

  // Scan rejection remains available when the inspector is closed.
  const drafts: DropdownItem[] =
    compact && commit.draftable
      ? [
          {
            key: "save-draft",
            icon: Save,
            label: m.annotation_save_draft(),
            disabled: !commit.enabled,
            onClick: decisions.saveDraft,
          },
        ]
      : [];
  const destructive: DropdownItem[] = [];
  if (compact && session.dirty)
    destructive.push({
      key: "discard",
      icon: Undo2,
      danger: true,
      label: m.annotation_discard_edits(),
      disabled: busy,
      onClick: decisions.discardEdits,
    });
  if (scan && commit.scanRejectable)
    destructive.push({
      key: "reject-scan",
      icon: Ban,
      danger: true,
      label: rejectScanLabel(scan),
      disabled: !view.ready,
      onClick: decisions.rejectScan,
    });
  const extraItems: DropdownItem[] =
    drafts.length > 0 && destructive.length > 0
      ? [...drafts, { type: "divider" }, ...destructive]
      : [...drafts, ...destructive];

  const showsDiscard = !compact && session.dirty;
  const showsDraft = !compact && commit.draftable;
  return (
    <ShellActions>
      {context.actions}
      {showsDiscard ? (
        <Button
          size="small"
          type="text"
          danger
          disabled={busy}
          onClick={decisions.discardEdits}
        >
          {m.annotation_discard_edits()}
        </Button>
      ) : null}
      {showsDraft ? (
        <Tooltip hotkey="mod+s" placement="bottom">
          <Button
            size="small"
            type="text"
            loading={session.saving === "draft"}
            disabled={!commit.enabled}
            onClick={decisions.saveDraft}
          >
            {m.annotation_save_draft()}
          </Button>
        </Tooltip>
      ) : null}
      {primary ? (
        <Tooltip
          hotkey={commit.next === "save" ? "mod+s" : "enter"}
          placement="bottom"
        >
          <Button
            size="small"
            type={commit.next === "advance" ? "default" : "primary"}
            loading={primary.loading}
            disabled={!commit.enabled}
            onClick={primary.run}
          >
            {primary.label}
          </Button>
        </Tooltip>
      ) : null}
      {context.actions || showsDiscard || showsDraft || primary ? (
        <span
          aria-hidden
          className="mx-1 h-4 w-px flex-none bg-border-secondary"
        />
      ) : null}
      <ActionIcon
        icon={History}
        size="header"
        pressed={mode.kind === "history" || mode.kind === "preview"}
        disabled={busy}
        title={m.annotation_history()}
        tooltipProps={{ placement: "bottom" }}
        onClick={onHistory}
      />
      {context.menu ? (
        context.menu({ disabled: busy, extraItems })
      ) : extraItems.length > 0 ? (
        <PageMenu
          variant="header"
          disabled={busy}
          label={m.item_actions({ name: review.filename })}
          items={extraItems}
        />
      ) : null}
    </ShellActions>
  );
}
