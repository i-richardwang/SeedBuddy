import { Progress as BaseProgress } from "@base-ui/react/progress";
import type { ReactNode } from "react";

import { cn } from "./cn";

export function Progress({
  value,
  max,
  className,
  size = "middle",
  "aria-label": label,
}: {
  value: number;
  max: number;
  className?: string;
  size?: "small" | "middle";
  "aria-label": string;
}) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <BaseProgress.Root
      aria-label={label}
      className={cn(size === "small" && "ui-progress-small", className)}
      max={max}
      value={value}
    >
      <BaseProgress.Track className="ui-progress-track">
        <BaseProgress.Indicator
          className="ui-progress-indicator"
          style={{ transform: `scaleX(${ratio})`, width: "100%" }}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

export function ProgressMeter({
  count,
  label,
  max,
  value,
}: {
  count: ReactNode;
  label: string;
  max: number;
  value: number;
}) {
  return (
    <div className="ui-progress-meter" role="status">
      <div className="ui-progress-meter-line">
        <span>{label}</span>
        <span className="ui-progress-meter-count">{count}</span>
      </div>
      <Progress aria-label={label} size="small" value={value} max={max} />
    </div>
  );
}
