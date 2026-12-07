import type { ReactNode } from "react";

import { SectionHeader } from "./SectionHeader";
import { Skeleton } from "./Skeleton";

export function SettingsGroup({
  children,
  extra,
  title,
}: {
  children: ReactNode;
  extra?: ReactNode;
  title: string;
}) {
  return (
    <section className="ui-settings-group">
      <div className="ui-settings-group-header">
        <SectionHeader title={title} extra={extra} />
      </div>
      <div className="ui-settings-group-panel">{children}</div>
    </section>
  );
}

export function SettingsRow({
  children,
  description,
  label,
}: {
  children: ReactNode;
  description?: ReactNode;
  label: ReactNode;
}) {
  return (
    <div className="ui-settings-row">
      <div className="ui-settings-row-label">
        <span className="ui-settings-row-title">{label}</span>
        {description != null ? (
          <span className="ui-settings-row-description">{description}</span>
        ) : null}
      </div>
      <div className="ui-settings-row-control">{children}</div>
    </div>
  );
}

export function SettingsValueRow({
  action,
  children,
  label,
}: {
  action?: ReactNode;
  children?: ReactNode;
  label: ReactNode;
}) {
  return (
    <div className="ui-settings-row ui-settings-value-row">
      <span className="ui-settings-value-row-label">{label}</span>
      <div className="ui-settings-value-row-body">
        {children != null ? (
          <span className="ui-settings-value-row-value">{children}</span>
        ) : null}
        {action != null ? (
          <div className="ui-settings-value-row-action">{action}</div>
        ) : null}
      </div>
    </div>
  );
}

export function SettingsGroupSkeleton({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden className="ui-settings-group">
      <div className="ui-settings-group-header">
        <Skeleton.Text size="lg" width="8em" />
      </div>
      <div className="ui-settings-group-panel">{children}</div>
    </div>
  );
}
