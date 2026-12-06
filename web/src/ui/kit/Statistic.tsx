import type { ReactNode } from "react";

import { Skeleton } from "./Skeleton";

export function StatisticHero({
  aside,
  facts,
  size = "default",
  title,
  value,
}: {
  aside?: ReactNode;
  facts?: ReactNode[];
  size?: "default" | "compact";
  title: ReactNode;
  value: ReactNode;
}) {
  const visibleFacts = facts?.filter((fact) => fact != null && fact !== false);
  return (
    <section className="ui-statistic-hero" data-size={size}>
      <div className="ui-statistic-hero-main">
        <div className="ui-statistic-hero-value">{value}</div>
        <div className="ui-statistic-hero-title">
          <span>{title}</span>
          {visibleFacts?.map((fact, index) => (
            <span className="ui-statistic-hero-fact" key={index}>
              {fact}
            </span>
          ))}
        </div>
      </div>
      {aside != null ? (
        <div className="ui-statistic-hero-aside">{aside}</div>
      ) : null}
    </section>
  );
}

export function StatisticHeroSkeleton({
  size = "default",
}: {
  size?: "default" | "compact";
}) {
  return (
    <div aria-hidden className="ui-statistic-hero" data-size={size}>
      <div className="ui-statistic-hero-main">
        <Skeleton className="ui-statistic-skeleton-hero" />
        <Skeleton.Text size={size === "compact" ? "xs" : "base"} width="8em" />
      </div>
    </div>
  );
}
