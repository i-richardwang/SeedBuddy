import type { LucideIcon, LucideProps } from "lucide-react";
import {
  type ComponentProps,
  type FC,
  isValidElement,
  type ReactNode,
} from "react";

import { cn } from "./cn";

export interface IconProps
  extends
    Omit<ComponentProps<"span">, "children" | "color" | "ref">,
    Pick<LucideProps, "fill" | "color"> {
  icon: LucideIcon | FC<LucideProps> | ReactNode;
  size?: number | string;
  spin?: boolean;
  strokeWidth?: number;
}

export function Icon({
  icon,
  size = "1em",
  color,
  fill = "transparent",
  className,
  spin,
  strokeWidth = 2,
  ...props
}: IconProps) {
  const Svg = icon as LucideIcon;
  const labeled = Boolean(props["aria-label"] || props["aria-labelledby"]);
  return (
    <span
      aria-hidden={labeled ? undefined : true}
      className={cn("ui-icon", spin && "ui-icon-spin", className)}
      role={labeled ? "img" : undefined}
      {...props}
    >
      {icon &&
        (isValidElement(icon) ? (
          icon
        ) : (
          <Svg
            color={color}
            fill={fill}
            height={size}
            size={size}
            strokeWidth={strokeWidth}
            width={size}
          />
        ))}
    </span>
  );
}

export function resolveIcon(
  icon: LucideIcon | ReactNode,
  size: number | string = 14,
): ReactNode {
  if (icon === undefined || icon === null) return null;
  if (
    isValidElement(icon) ||
    typeof icon === "string" ||
    typeof icon === "number"
  ) {
    return icon;
  }
  return <Icon icon={icon} size={size} />;
}
