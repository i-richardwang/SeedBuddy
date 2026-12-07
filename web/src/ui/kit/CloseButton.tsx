import { X } from "lucide-react";
import type { ComponentProps } from "react";

import { m } from "../../paraglide/messages";
import { cn } from "./cn";

type CloseButtonSize = "small" | "middle";

const SIZE = {
  small: "ui-close-button-small",
  middle: "ui-close-button-middle",
} as const;

const GLYPH = { small: 14, middle: 16 } as const;

interface CloseButtonProps extends Omit<
  ComponentProps<"button">,
  "children" | "type"
> {
  /** `middle` (32px, 40px hit area) for overlays and mobile chrome; `small` (24px, 32px hit area) for toasts. */
  size?: CloseButtonSize;
}

/**
 * The one dismiss control for overlays and panels. Compose with a Base UI close part via `render`,
 * e.g. `<Dialog.Close render={<CloseButton />} />`, or pass `onClick` directly.
 */
export function CloseButton({
  "aria-label": ariaLabel,
  className,
  size = "middle",
  ...props
}: CloseButtonProps) {
  return (
    <button
      {...props}
      aria-label={ariaLabel ?? m.ui_close()}
      className={cn("ui-close-button", SIZE[size], className)}
      type="button"
    >
      <X aria-hidden size={GLYPH[size]} />
    </button>
  );
}

// Recognized as a native <button> by popup triggers (see nativeButton.ts).
CloseButton.displayName = "CloseButton";
