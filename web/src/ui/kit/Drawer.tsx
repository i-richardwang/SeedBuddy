import { Dialog } from "@base-ui/react/dialog";
import { AnimatePresence, type MotionProps, motion } from "motion/react";
import type { CSSProperties, ReactNode } from "react";

import { CloseButton } from "./CloseButton";
import { cn } from "./cn";
import {
  DialogPresenceBackdrop,
  DialogPresenceRoot,
  useDialogPresence,
} from "./dialogPresence";
import { defaultPortalContainer } from "./floating";
import { panelTransition } from "./motionToken";

type DrawerPlacement = "left" | "right";

const POPUP_PLACEMENT = {
  left: "ui-drawer-popup-left",
  right: "ui-drawer-popup-right",
} satisfies Record<DrawerPlacement, string>;

const PANEL_PLACEMENT = {
  left: "ui-drawer-panel-left",
  right: "ui-drawer-panel-right",
} satisfies Record<DrawerPlacement, string>;

const offscreen: Record<DrawerPlacement, { x: string }> = {
  left: { x: "-100%" },
  right: { x: "100%" },
};

const drawerMotionConfig = (placement: DrawerPlacement): MotionProps => ({
  animate: { x: 0 },
  exit: {
    ...offscreen[placement],
    transition: panelTransition("drawer", "exit"),
  },
  initial: offscreen[placement],
  transition: panelTransition("drawer", "enter"),
});

function DrawerPopup({
  "aria-label": ariaLabel,
  children,
  placement,
  width,
  previewing,
}: {
  "aria-label"?: string;
  children: ReactNode;
  placement: DrawerPlacement;
  width: number;
  previewing: boolean;
}) {
  const { onExitComplete, open } = useDialogPresence();

  return (
    <Dialog.Popup
      aria-label={ariaLabel}
      className={cn(
        "ui-drawer-popup",
        POPUP_PLACEMENT[placement],
        previewing && "ui-drawer-preview",
      )}
      style={{ "--ui-drawer-width": `${width}px` } as CSSProperties}
    >
      <AnimatePresence onExitComplete={onExitComplete}>
        {open ? (
          <motion.div
            {...drawerMotionConfig(placement)}
            className={cn("ui-drawer-panel", PANEL_PLACEMENT[placement])}
            key="drawer-popup-panel"
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </Dialog.Popup>
  );
}

type DrawerProps = {
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  open: boolean;
  placement?: DrawerPlacement;
  width: number;
} & (
  | {
      "aria-label": string;
      flush: true;
      previewing?: boolean;
      title?: never;
    }
  | {
      "aria-label"?: never;
      flush?: false;
      previewing?: never;
      title: ReactNode;
    }
);

export function Drawer({
  "aria-label": ariaLabel,
  flush = false,
  footer,
  open,
  placement = "right",
  previewing = false,
  width,
  title,
  onClose,
  children,
}: DrawerProps) {
  return (
    <DialogPresenceRoot
      disablePointerDismissal={previewing}
      modal={!previewing}
      onOpenChange={(nextOpen) => {
        if (open && !nextOpen) onClose();
      }}
      open={open}
    >
      <Dialog.Portal container={defaultPortalContainer()}>
        {previewing ? null : (
          <DialogPresenceBackdrop className="ui-drawer-backdrop" />
        )}
        <DrawerPopup
          previewing={previewing}
          aria-label={ariaLabel}
          placement={placement}
          width={width}
        >
          {flush ? null : (
            <div className="ui-drawer-header">
              <Dialog.Title className="ui-drawer-title">{title}</Dialog.Title>
              <Dialog.Close
                render={<CloseButton className="ui-drawer-close" />}
              />
            </div>
          )}
          <div
            className={cn(
              "ui-drawer-content",
              flush && "ui-drawer-content-flush",
            )}
          >
            <div
              className={cn(
                "ui-drawer-body-content",
                flush && "ui-drawer-body-flush",
              )}
            >
              {children}
            </div>
          </div>
          {footer != null ? (
            <div className="ui-drawer-footer">{footer}</div>
          ) : null}
        </DrawerPopup>
      </Dialog.Portal>
    </DialogPresenceRoot>
  );
}
