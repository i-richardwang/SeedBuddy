import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { LucideIcon } from "lucide-react";
import { animate, press } from "motion";
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";

import { cn } from "./cn";
import { resolveIcon } from "./Icon";
import { springTransition } from "./motionToken";

type ButtonType = "default" | "primary" | "dashed" | "text";
type ButtonSize = "small" | "middle" | "large";

export interface ButtonProps extends Omit<
  useRender.ComponentProps<"button">,
  "type"
> {
  block?: boolean;
  /** Applies destructive/error styling across all button types. */
  danger?: boolean;
  /** Aligns label flush with the inline-start edge by offsetting horizontal padding. */
  flush?: "start";
  htmlType?: "button" | "submit" | "reset";
  icon?: LucideIcon | ReactNode;
  iconPosition?: "start" | "end";
  loading?: boolean;
  size?: ButtonSize;
  type?: ButtonType;
}

const SIZE = {
  small: "ui-button-size-small",
  middle: "ui-button-size-middle",
  large: "ui-button-size-large",
} as const;

const ICON_ONLY = {
  small: "ui-button-icon-only-small",
  middle: "ui-button-icon-only-middle",
  large: "ui-button-icon-only-large",
} as const;

const ICON_SIZE = {
  small: 14,
  middle: 16,
  large: 18,
} as const;

const TAP = { scale: 0.98 };
const TAP_SPRING = { damping: 26, mass: 0.6, stiffness: 600 };

function usePressScale(enabled: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    return press(element, (target) => {
      animate(target, TAP, springTransition(TAP_SPRING));
      return () => animate(target, { scale: 1 }, springTransition(TAP_SPRING));
    });
  }, [enabled]);
  return ref;
}

const VARIANT = {
  dashed: "ui-button-variant-dashed",
  default: "ui-button-variant-default",
  primary: "ui-button-variant-primary",
  text: "ui-button-variant-text",
} as const;

export function Button({
  block,
  children,
  className,
  danger = false,
  disabled,
  flush,
  htmlType = "button",
  icon,
  iconPosition = "start",
  loading,
  onClick,
  ref,
  render,
  size = "middle",
  type = "default",
  ...props
}: ButtonProps) {
  const interactionDisabled = Boolean(disabled || loading);
  const pressRef = usePressScale(!interactionDisabled);

  const hasChildren =
    children !== undefined &&
    children !== null &&
    children !== false &&
    children !== "";
  const iconOnly = !hasChildren && Boolean(loading || icon);

  const defaultProps = {
    className: cn(
      "ui-button",
      SIZE[size],
      type === "primary" && danger
        ? "ui-button-danger-solid"
        : cn(VARIANT[type], danger && "ui-button-danger"),
      block && "ui-button-block",
      flush === "start" && "ui-button-flush-start",
      iconPosition === "end" && "ui-button-icon-end",
      iconOnly && ["ui-button-icon-only", ICON_ONLY[size]],
      className,
    ),
    children: (
      <>
        <span
          aria-hidden={!loading}
          className={cn(
            "ui-button-icon-box ui-button-spinner-slot",
            loading && "ui-button-spinner-slot-show",
            iconPosition === "end" && "ui-button-spinner-slot-end",
          )}
        >
          <span className="ui-button-spinner" />
        </span>
        {icon && !loading ? (
          <span className="ui-button-icon-box">
            {resolveIcon(icon, ICON_SIZE[size])}
          </span>
        ) : null}
        {children}
      </>
    ),
    ...(render ? undefined : { disabled, type: htmlType }),
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (interactionDisabled) {
        event.preventDefault();
        return;
      }
      onClick?.(event);
    },
  };

  return useRender({
    defaultTagName: "button",
    // Override caller props so loading/disabled state stays authoritative.
    props: mergeProps<"button">(defaultProps, props, {
      "aria-busy": loading || undefined,
      "aria-disabled": interactionDisabled || undefined,
    }),
    ref: ref ? [pressRef, ref] : pressRef,
    render,
  });
}

// Recognized as a native <button> by popup triggers (see nativeButton.ts).
Button.displayName = "Button";
