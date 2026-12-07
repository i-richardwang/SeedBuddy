import type { ReactNode } from "react";

import { m } from "../../paraglide/messages";
import { Block } from "./Block";
import { cn } from "./cn";
import { Icon, type IconProps } from "./Icon";

export interface EmptyProps {
  action?: ReactNode;
  description?: ReactNode;
  icon?: IconProps["icon"];
  type?: "default" | "page";
  title?: ReactNode;
}

function EmptyImage() {
  return (
    <svg
      height="41"
      viewBox="0 0 64 41"
      width="64"
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{m.ui_no_data()}</title>
      <ellipse
        className="ui-empty-image-shadow"
        cx="32"
        cy="35"
        rx="26"
        ry="5"
      />
      <rect
        className="ui-empty-image-card"
        height="30"
        rx="4"
        width="36"
        x="14"
        y="2.5"
      />
      <rect
        className="ui-empty-image-line"
        height="3"
        rx="1.5"
        width="22"
        x="21"
        y="10"
      />
      <rect
        className="ui-empty-image-line"
        height="3"
        rx="1.5"
        width="22"
        x="21"
        y="16"
      />
      <rect
        className="ui-empty-image-line"
        height="3"
        rx="1.5"
        width="13"
        x="21"
        y="22"
      />
    </svg>
  );
}

export function Empty({
  title,
  description,
  icon,
  action,
  type = "default",
}: EmptyProps) {
  return (
    <div className={cn("ui-empty", type === "page" && "ui-empty-page")}>
      {icon ? (
        <Block
          align="center"
          className="ui-empty-icon-box"
          justify="center"
          variant="outlined"
        >
          <Icon
            className="ui-empty-icon"
            icon={icon}
            size={24}
            strokeWidth={1.5}
          />
        </Block>
      ) : (
        <EmptyImage />
      )}
      <div className="ui-empty-text">
        {title && <div className="ui-empty-title">{title}</div>}
        {description && (
          <div className="ui-empty-description">{description}</div>
        )}
      </div>
      {action && <div className="ui-empty-action">{action}</div>}
    </div>
  );
}

export function EmptyPlace({
  children,
  variant = "borderless",
}: {
  children: ReactNode;
  variant?: "outlined" | "borderless";
}) {
  return (
    <div className="ui-empty-place" data-variant={variant}>
      {children}
    </div>
  );
}
