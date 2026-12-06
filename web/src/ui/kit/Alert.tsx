import {
  ChevronRight,
  CircleCheck,
  Info,
  type LucideIcon,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";

import { m } from "../../paraglide/messages";
import { cn } from "./cn";
import { Icon } from "./Icon";
import { Snippet } from "./Snippet";

type AlertType = "info" | "success" | "warning" | "error";

interface AlertProps {
  action?: ReactNode;
  description?: ReactNode;
  detail?: string;
  title: ReactNode;
  type: AlertType;
}

const TONE = {
  error: "ui-alert-tone-error",
  info: "ui-alert-tone-info",
  success: "ui-alert-tone-success",
  warning: "ui-alert-tone-warning",
} satisfies Record<AlertType, string>;

const TYPE_ICONS = {
  error: XCircle,
  info: Info,
  success: CircleCheck,
  warning: TriangleAlert,
} satisfies Record<AlertType, LucideIcon>;

export function Alert({
  action,
  description,
  detail,
  title,
  type,
}: AlertProps) {
  const hasDescription =
    (description !== undefined && description !== null) || Boolean(detail);
  return (
    <div
      className={cn(
        TONE[type],
        "ui-alert",
        !hasDescription && "ui-alert-centered",
      )}
      role={type === "error" || type === "warning" ? "alert" : "status"}
    >
      <span aria-hidden="true" className="ui-alert-icon">
        <Icon icon={TYPE_ICONS[type]} size={hasDescription ? 18 : 16} />
      </span>
      <div className="ui-alert-content">
        <div className="ui-alert-title">{title}</div>
        {description != null && (
          <div className="ui-alert-description">{description}</div>
        )}
        {detail ? (
          <details className="ui-alert-detail">
            <summary className="ui-alert-detail-summary">
              <Icon
                className="ui-alert-detail-indicator"
                icon={ChevronRight}
                size={12}
              />
              {m.details_label()}
            </summary>
            <Snippet>{detail}</Snippet>
          </details>
        ) : null}
      </div>
      {action && <div className="ui-alert-action">{action}</div>}
    </div>
  );
}
