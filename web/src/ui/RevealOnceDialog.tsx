import { useRouter } from "@tanstack/react-router";
import { CircleCheck } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { m } from "../paraglide/messages";
import { Button } from "./kit/Button";
import { Flexbox } from "./kit/Flex";
import { Icon } from "./kit/Icon";
import { Modal, type ModalWidth } from "./kit/Modal";
import { Text } from "./kit/Text";

/** Displays a one-time secret, retaining the value during the exit animation and requiring explicit dismissal. */
export function RevealOnceDialog<T>({
  revealed,
  onClose,
  title,
  hint,
  width,
  children,
}: {
  revealed: T | null;
  onClose: () => void;
  title: ReactNode;
  hint: ReactNode;
  width?: ModalWidth;
  children: (revealed: T) => ReactNode;
}) {
  const router = useRouter();
  const dismissed = useRef(false);
  const [retained, setRetained] = useState(revealed);
  useEffect(() => {
    if (revealed !== null) {
      dismissed.current = false;
      setRetained(revealed);
    }
  }, [revealed]);
  const shown = revealed ?? retained;
  const close = () => {
    if (dismissed.current || revealed === null) return;
    dismissed.current = true;
    onClose();
    void router.invalidate();
  };
  if (shown === null) return null;
  return (
    <Modal
      open={revealed !== null}
      width={width}
      title={
        <span className="flex items-center gap-2">
          <Icon icon={CircleCheck} size={18} className="text-success-text" />
          {title}
        </span>
      }
      dismissOnBackdrop={false}
      onClose={close}
      afterClose={() => setRetained(null)}
      footer={
        <Button block type="primary" onClick={close}>
          {m.ui_done()}
        </Button>
      }
    >
      <Flexbox gap={16}>
        {children(shown)}
        <Text size="xs" type="tertiary">
          {hint}
        </Text>
      </Flexbox>
    </Modal>
  );
}
