import { Button, type ButtonProps } from "./Button";
import { cn } from "./cn";
import { Icon, type IconProps } from "./Icon";
import { Tooltip, type TooltipProps } from "./Tooltip";

type ActionIconSize = "small" | "middle" | "header";

export interface ActionIconProps extends Omit<
  ButtonProps,
  "children" | "icon" | "size" | "type" | "title" | "danger" | "aria-pressed"
> {
  danger?: boolean;
  icon: IconProps["icon"];
  pressed?: boolean;
  size?: ActionIconSize;
  title?: TooltipProps["title"];
  tooltipProps?: Omit<TooltipProps, "children" | "title">;
}

const SIZE = {
  small: { button: "small", className: "ui-action-icon-small", glyph: 14 },
  middle: { button: "middle", className: undefined, glyph: 16 },
  header: { button: "middle", className: "ui-action-icon-header", glyph: 16 },
} as const;

export function ActionIcon({
  className,
  danger,
  disabled,
  icon,
  pressed,
  size = "middle",
  title,
  tooltipProps,
  ...props
}: ActionIconProps) {
  const preset = SIZE[size];
  // Tooltip does not label its trigger; fall back to a string title for aria-label.
  const ariaLabel =
    props["aria-label"] ?? (typeof title === "string" ? title : undefined);
  const button = (
    <Button
      {...props}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      className={cn(
        "ui-action-icon",
        preset.className,
        danger && "ui-action-icon-danger",
        className,
      )}
      disabled={disabled}
      htmlType="button"
      icon={
        <Icon
          icon={icon}
          size={preset.glyph}
          className="ui-action-icon-glyph"
        />
      }
      size={preset.button}
      type="text"
    />
  );
  if (!title) return button;
  return (
    <Tooltip title={title} {...tooltipProps}>
      {button}
    </Tooltip>
  );
}

// Recognized as a native <button> by popup triggers (see nativeButton.ts).
ActionIcon.displayName = "ActionIcon";
