import type { ComponentProps } from "react";

import { cn } from "./cn";

type TagSize = "small" | "middle";
type TagStatusColor = "success" | "warning" | "error" | "info";

const COLOR = {
  error: "ui-tag-error",
  info: "ui-tag-info",
  success: "ui-tag-success",
  warning: "ui-tag-warning",
} satisfies Record<TagStatusColor, string>;

interface TagProps extends Omit<ComponentProps<"span">, "color"> {
  color?: TagStatusColor;
  size?: TagSize;
}

const SIZE = {
  middle: "ui-tag-middle",
  small: "ui-tag-small",
} as const;

export function Tag({
  children,
  className,
  color,
  size = "middle",
  ...props
}: TagProps) {
  return (
    <span
      className={cn("ui-tag", SIZE[size], color && COLOR[color], className)}
      {...props}
    >
      {children}
    </span>
  );
}
