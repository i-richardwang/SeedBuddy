import type { ReactNode } from "react";

import type { WorkbenchView } from "../../domain/annotation/workbench";
import { m } from "../../paraglide/messages";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { WorkbenchAlert } from "../../ui/shell/Workbench";
import { HoldBeforeButton } from "./HoldBeforeButton";

/** The one message above the canvas. The page's own alert shows when the workbench has none. */
export function WorkbenchNotice({
  view,
  fallback,
  rejectLabel,
  onReload,
  onReject,
  onExitPreview,
  onBefore,
}: {
  view: WorkbenchView;
  fallback: ReactNode;
  rejectLabel: string | null;
  onReload: () => void;
  onReject: () => void;
  onExitPreview: () => void;
  onBefore: (held: boolean) => void;
}) {
  const notice = () => {
    switch (view.notice) {
      case "conflict":
        return (
          <Alert
            type="warning"
            title={m.annotation_conflict()}
            description={m.annotation_conflict_description()}
            action={
              <Button size="small" onClick={onReload}>
                {m.annotation_reload()}
              </Button>
            }
          />
        );
      case "scanConflict":
        return (
          <Alert
            type="warning"
            title={m.ai_scan_conflict()}
            action={
              <Button
                size="small"
                danger
                disabled={!view.ready}
                onClick={onReject}
              >
                {rejectLabel}
              </Button>
            }
          />
        );
      case "preview":
        return (
          <Alert
            type="info"
            title={m.history_preview_banner()}
            action={
              <Button size="small" onClick={onExitPreview}>
                {m.history_preview_exit()}
              </Button>
            }
          />
        );
      case "redraw":
        return (
          <Alert
            type="info"
            title={m.ai_redraw_compare()}
            action={
              <HoldBeforeButton
                before={view.mode.kind === "compare"}
                onBefore={onBefore}
              />
            }
          />
        );
      case null:
        return fallback;
    }
  };
  const shown = notice();
  return shown ? <WorkbenchAlert>{shown}</WorkbenchAlert> : null;
}
