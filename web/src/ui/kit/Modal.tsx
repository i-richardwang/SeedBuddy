import { Dialog } from "@base-ui/react/dialog";
import { AnimatePresence, type MotionProps, motion } from "motion/react";
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { m } from "../../paraglide/messages";
import { Button } from "./Button";
import { CloseButton } from "./CloseButton";
import { cn } from "./cn";
import {
  DialogPresenceBackdrop,
  DialogPresenceRoot,
  useDialogPresence,
} from "./dialogPresence";
import { defaultPortalContainer } from "./floating";
import { panelTransition } from "./motionToken";
import { useScrollEdges } from "./ScrollShadow";

const modalMotionConfig = (): MotionProps => ({
  animate: { opacity: 1, scale: 1 },
  exit: {
    opacity: 0,
    scale: 0.98,
    transition: panelTransition("modal", "exit"),
  },
  initial: { opacity: 0, scale: 0.97 },
  transition: panelTransition("modal", "enter"),
});

export type ModalWidth = "default" | "wide";

const WIDTH = {
  default: undefined,
  wide: "ui-modal-popup-inner-wide",
} as const;

type ModalProps = {
  afterClose?: () => void;
  busy?: boolean;
  children?: ReactNode;
  dismissOnBackdrop?: boolean;
  onClose: () => void;
  open: boolean;
  title: ReactNode;
  width?: ModalWidth;
} & (
  | {
      danger?: boolean;
      footer?: undefined;
      formId?: string;
      okDisabled?: boolean;
      okText: ReactNode;
      onOk?: () => void;
    }
  | {
      footer: ReactNode;
      danger?: never;
      formId?: never;
      okDisabled?: never;
      okText?: never;
      onOk?: never;
    }
);

export function Modal({
  open,
  title,
  children,
  onClose,
  busy = false,
  dismissOnBackdrop = true,
  width = "default",
  afterClose,
  footer,
  okText,
  onOk,
  formId,
  danger,
  okDisabled,
}: ModalProps) {
  const [isDenying, setIsDenying] = useState(false);

  const footerNode =
    footer === undefined ? (
      <>
        <Button disabled={busy} onClick={onClose}>
          {m.ui_cancel()}
        </Button>
        <Button
          danger={danger}
          disabled={okDisabled}
          form={formId}
          htmlType={formId === undefined ? "button" : "submit"}
          loading={busy}
          onClick={onOk}
          type="primary"
        >
          {okText}
        </Button>
      </>
    ) : (
      footer
    );

  return (
    <DialogPresenceRoot
      onExitComplete={afterClose}
      onOpenChange={(nextOpen, details) => {
        if (!open || nextOpen) return;
        if (
          details.reason === "outside-press" &&
          (busy || !dismissOnBackdrop)
        ) {
          setIsDenying(true);
          return;
        }
        if (busy) return;
        onClose();
      }}
      open={open}
    >
      <Dialog.Portal container={defaultPortalContainer()}>
        <DialogPresenceBackdrop className="ui-modal-backdrop" />
        <ModalPopup
          className={cn(WIDTH[width], isDenying && "ui-modal-deny-animation")}
          onDenyEnd={() => setIsDenying(false)}
        >
          <div className="ui-modal-header">
            <Dialog.Title className="ui-modal-title">{title}</Dialog.Title>
            <div className="ui-modal-header-actions">
              <Dialog.Close render={<CloseButton />} />
            </div>
          </div>
          {children != null && <ModalContent>{children}</ModalContent>}
          {footerNode !== null && (
            <div className="ui-modal-footer">{footerNode}</div>
          )}
        </ModalPopup>
      </Dialog.Portal>
    </DialogPresenceRoot>
  );
}

function ModalContent({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(ref, children);
  return (
    <div
      className="ui-modal-content"
      data-overflow-bottom={edges.bottom || undefined}
      data-overflow-top={edges.top || undefined}
      ref={ref}
    >
      {children}
    </div>
  );
}

function ModalPopup({
  children,
  className,
  onDenyEnd,
}: {
  children: ReactNode;
  className?: string;
  onDenyEnd: () => void;
}) {
  const { onExitComplete, open } = useDialogPresence();
  return (
    <Dialog.Popup className="ui-modal-popup">
      <AnimatePresence onExitComplete={onExitComplete}>
        {open ? (
          <motion.div
            {...modalMotionConfig()}
            className={cn("ui-modal-popup-inner", className)}
            key="modal-popup-panel"
            onAnimationEnd={(event) => {
              if (event.animationName === "ui-modal-deny") onDenyEnd();
            }}
          >
            {children}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </Dialog.Popup>
  );
}

interface ConfirmConfig {
  content?: ReactNode;
  danger?: boolean;
  okText: ReactNode;
  onCancel?: () => void;
  /** Returning a Promise keeps the dialog busy until settled; rejection leaves it open. */
  onOk: () => void | Promise<void>;
  title: ReactNode;
}

interface ConfirmEntry {
  config: ConfirmConfig;
  id: number;
  open: boolean;
}

// Mounted confirms transition to open=false for exit animation; unmounted ones are removed immediately.
let confirmStack: ConfirmEntry[] = [];
let confirmSeed = 0;
const mountedConfirms = new Set<number>();
const confirmListeners = new Set<() => void>();

function setConfirmStack(next: ConfirmEntry[]) {
  confirmStack = next;
  for (const listener of confirmListeners) listener();
}

const subscribeConfirms = (listener: () => void) => {
  confirmListeners.add(listener);
  return () => {
    confirmListeners.delete(listener);
  };
};

const NO_CONFIRMS: ConfirmEntry[] = [];

const closeConfirm = (id: number) =>
  setConfirmStack(
    mountedConfirms.has(id)
      ? confirmStack.map((entry) =>
          entry.id === id ? { ...entry, open: false } : entry,
        )
      : confirmStack.filter((entry) => entry.id !== id),
  );

/** Opens an imperative confirmation dialog via `<ModalHost />`; returns a callback to dismiss it. */
export function confirmModal(config: ConfirmConfig): () => void {
  const id = confirmSeed++;
  setConfirmStack([...confirmStack, { config, id, open: true }]);
  return () => closeConfirm(id);
}

function ConfirmDialog({ entry }: { entry: ConfirmEntry }) {
  const { config, id, open } = entry;
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    mountedConfirms.add(id);
    return () => {
      mountedConfirms.delete(id);
    };
  }, [id]);
  const ok = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const result = config.onOk();
      if (result) {
        setBusy(true);
        await result;
      }
    } catch {
      busyRef.current = false;
      setBusy(false);
      return;
    }
    closeConfirm(id);
  };
  return (
    <Modal
      open={open}
      title={config.title}
      busy={busy}
      onClose={() => {
        closeConfirm(id);
        config.onCancel?.();
      }}
      okText={config.okText}
      danger={config.danger}
      onOk={() => void ok()}
      afterClose={() =>
        setConfirmStack(confirmStack.filter((item) => item.id !== id))
      }
    >
      {config.content}
    </Modal>
  );
}

/** Mount once at the app root. */
export function ModalHost() {
  const stack = useSyncExternalStore(
    subscribeConfirms,
    () => confirmStack,
    () => NO_CONFIRMS,
  );
  return stack.map((entry) => <ConfirmDialog entry={entry} key={entry.id} />);
}
