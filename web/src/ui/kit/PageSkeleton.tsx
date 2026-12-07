import type { ReactNode } from "react";

import { m } from "../../paraglide/messages";
import { Skeleton } from "./Skeleton";

const LINE_WIDTHS = ["68%", "52%", "76%", "58%"] as const;
const HEAD = [96, 72, 64, 48];

export function PageSkeleton({ children }: { children: ReactNode }) {
  return (
    <div aria-busy="true" className="ui-page-skeleton">
      <output aria-live="polite" className="sr-only">
        {m.ui_page_loading()}
      </output>
      {children}
    </div>
  );
}

export function PageHeaderSkeleton({
  description,
  icon,
  meta,
}: {
  description?: boolean;
  icon?: boolean;
  meta?: boolean;
}) {
  return (
    <div aria-hidden className="ui-page-skeleton-header">
      {icon ? <Skeleton className="ui-page-skeleton-icon" /> : null}
      <div className="ui-page-skeleton-heading">
        <Skeleton className="ui-page-skeleton-title" />
        {description ? <Skeleton.Text width="46%" /> : null}
        {meta ? <Skeleton.Text size="xs" width="16em" /> : null}
      </div>
    </div>
  );
}

export function TabsSkeleton({ tabs }: { tabs: number }) {
  return (
    <div aria-hidden className="ui-tabs ui-tabs-skeleton">
      <div className="ui-tabs-list">
        {Array.from({ length: tabs }, (_, index) => (
          <span className="ui-tabs-tab" key={index}>
            <Skeleton.Inline width="4em" />
          </span>
        ))}
      </div>
    </div>
  );
}

export function TableSkeleton({
  rows = 6,
  variant = "outlined",
}: {
  rows?: number;
  variant?: "outlined" | "borderless";
}) {
  return (
    <div aria-hidden className="ui-page-skeleton-table" data-variant={variant}>
      <div className="ui-page-skeleton-thead">
        {HEAD.map((width) => (
          <Skeleton
            className="ui-page-skeleton-thead-cell"
            key={width}
            width={width}
          />
        ))}
      </div>
      {Array.from({ length: rows }, (_, index) => (
        <div className="ui-page-skeleton-row" key={index}>
          <div className="ui-page-skeleton-copy">
            <Skeleton.Text width={LINE_WIDTHS[index % LINE_WIDTHS.length]!} />
          </div>
          <Skeleton className="ui-page-skeleton-tag" />
          <Skeleton className="ui-page-skeleton-cell" />
        </div>
      ))}
    </div>
  );
}
