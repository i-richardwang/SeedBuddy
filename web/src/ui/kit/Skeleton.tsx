import type { HTMLAttributes } from "react";

import { cn } from "./cn";

type Length = number | string;

interface SkeletonProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "style"
> {
  height?: Length;
  radius?: Length;
  width?: Length;
}

function SkeletonRoot({
  width,
  height,
  radius,
  className,
  ...rest
}: SkeletonProps) {
  return (
    <div
      className={cn("ui-skeleton", className)}
      style={{ borderRadius: radius, height, width }}
      {...rest}
    />
  );
}

function SkeletonInline({ width }: { width: Length }) {
  return (
    <span
      aria-hidden
      className="ui-skeleton ui-skeleton-inline"
      style={{ width }}
    />
  );
}

const LINE_SIZE = {
  xs: "ui-skeleton-line-xs",
  base: "ui-skeleton-line-base",
  lg: "ui-skeleton-line-lg",
} as const;

function SkeletonText({
  size = "base",
  width,
}: {
  size?: keyof typeof LINE_SIZE;
  width: Length;
}) {
  return (
    <div className="ui-skeleton-text">
      <div
        className={cn("ui-skeleton ui-skeleton-line", LINE_SIZE[size])}
        style={{ width }}
      />
    </div>
  );
}

function SkeletonButton({
  className,
  icon,
  size = "middle",
}: {
  className?: string;
  icon?: boolean;
  size?: "middle" | "small";
}) {
  return (
    <div
      aria-hidden
      className={cn("ui-skeleton ui-skeleton-button", className)}
      data-icon={icon || undefined}
      data-size={size}
    />
  );
}

export const Skeleton = Object.assign(SkeletonRoot, {
  Button: SkeletonButton,
  Inline: SkeletonInline,
  Text: SkeletonText,
});
