import { Dialog } from "@base-ui/react/dialog";
import { motion } from "motion/react";
import { createContext, use, useCallback, useMemo, useState } from "react";

import { backdropTransition } from "./motionToken";

// Keeps Base UI's Dialog.Root mounted (always open) until Motion's exit animation calls onExitComplete.
interface DialogPresence {
  onExitComplete: () => void;
  open: boolean;
}

const DialogPresenceContext = createContext<DialogPresence>({
  onExitComplete: () => undefined,
  open: false,
});

export const useDialogPresence = () => use(DialogPresenceContext);

type DialogPresenceRootProps = Pick<
  Dialog.Root.Props,
  "children" | "disablePointerDismissal" | "modal" | "onOpenChange"
> & {
  onExitComplete?: () => void;
  open: boolean;
};

export function DialogPresenceRoot({
  children,
  disablePointerDismissal,
  modal = true,
  onExitComplete: onExitCompleteProp,
  onOpenChange,
  open,
}: DialogPresenceRootProps) {
  const [isPresent, setIsPresent] = useState(open);
  if (open && !isPresent) setIsPresent(true);

  const onExitComplete = useCallback(() => {
    setIsPresent(false);
    onExitCompleteProp?.();
  }, [onExitCompleteProp]);

  const presence = useMemo(
    () => ({ onExitComplete, open }),
    [onExitComplete, open],
  );

  if (!isPresent) return null;

  return (
    <DialogPresenceContext value={presence}>
      <Dialog.Root
        disablePointerDismissal={disablePointerDismissal}
        modal={modal}
        onOpenChange={onOpenChange}
        open
      >
        {children}
      </Dialog.Root>
    </DialogPresenceContext>
  );
}

export function DialogPresenceBackdrop({ className }: { className: string }) {
  const { open } = useDialogPresence();
  return (
    <Dialog.Backdrop
      className={className}
      render={
        <motion.div
          animate={{ opacity: open ? 1 : 0 }}
          initial={{ opacity: 0 }}
          transition={backdropTransition()}
        />
      }
    />
  );
}
