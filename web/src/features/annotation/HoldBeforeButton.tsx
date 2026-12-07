import { Eye } from "lucide-react";
import { useRef } from "react";

import { m } from "../../paraglide/messages";
import { Button } from "../../ui/kit/Button";
import { Hotkey } from "../../ui/kit/Hotkey";

export function HoldBeforeButton({
  before,
  onBefore,
}: {
  before: boolean;
  onBefore: (down: boolean) => void;
}) {
  const pointer = useRef(false);
  return (
    <Button
      size="small"
      icon={Eye}
      aria-pressed={before}
      className={
        before ? "border-primary-border bg-primary-bg-hover" : undefined
      }
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = true;
        onBefore(true);
      }}
      onPointerUp={() => onBefore(false)}
      onPointerCancel={() => {
        pointer.current = false;
        onBefore(false);
      }}
      onClick={(event) => {
        if (!pointer.current || event.detail === 0) onBefore(!before);
        pointer.current = false;
      }}
    >
      {m.ai_hold_before()} <Hotkey compact keys="v" />
    </Button>
  );
}
