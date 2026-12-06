import type { ElementType, HTMLAttributes, ReactNode } from "react";

import { cn } from "./cn";

const SIZE = {
  xs: "ui-text-xs",
  base: "ui-text-base",
  lg: "ui-text-lg",
  xl: "ui-text-xl",
} as const;

interface TextProps extends HTMLAttributes<HTMLDivElement> {
  as?: ElementType;
  disabled?: boolean;
  ellipsis?: boolean;
  size?: keyof typeof SIZE;
  type?:
    | "secondary"
    | "tertiary"
    | "quaternary"
    | "info"
    | "success"
    | "warning"
    | "error";
  weight?: "regular" | "medium" | "semibold";
}

export function Text({
  as: Container = "div",
  children,
  className,
  disabled,
  ellipsis,
  size,
  type,
  weight,
  ...rest
}: TextProps): ReactNode {
  return (
    <Container
      {...rest}
      className={cn(
        "ui-text",
        size && SIZE[size],
        ellipsis && "ui-text-ellipsis",
        className,
      )}
      data-disabled={disabled ? "" : undefined}
      data-type={type}
      data-weight={weight}
    >
      {children}
    </Container>
  );
}
