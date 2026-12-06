import { Calendar, TriangleAlert } from "lucide-react";

import type { UnitBaseline } from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Icon } from "../../ui/kit/Icon";
import { Text } from "../../ui/kit/Text";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { baselineGapLabel, observationLabel } from "./labels";

export function UnitBaselineValue({
  baseline,
  observations,
  compact = false,
}: {
  baseline: UnitBaseline | null;
  observations: readonly ExperimentObservation[];
  /** Single-line presentation for dense table cells; moves date & gap detail to Tooltip. */
  compact?: boolean;
}) {
  if (!baseline) return <Absent />;
  const { named, wanted } = baseline;
  if (baseline.count === null && !wanted && !named) return <Absent />;
  const observation = observations.find(
    (item) => item.id === baseline.observation,
  );
  const day = observation ? observationLabel(observation) : "";
  const byPerson = baseline.source === "review" || baseline.source === "manual";
  const caption =
    baseline.gap !== null
      ? m.unit_baseline_gap_on({ day, gap: baselineGapLabel(baseline.gap) })
      : named
        ? day
        : null;
  const notes = [
    ...(compact && caption ? [caption] : []),
    ...(wanted && baseline.gap !== "zero" ? [m.unit_baseline_wanted()] : []),
    ...(named ? [m.unit_baseline_named({ day })] : []),
  ];
  const value = compact ? (
    <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap">
      <Text
        as="span"
        type={wanted ? "warning" : byPerson ? undefined : "tertiary"}
        weight={wanted || byPerson ? "medium" : undefined}
        className="tabular-nums"
      >
        {baseline.count === null ? (
          wanted ? (
            m.unit_baseline_missing()
          ) : (
            <Absent />
          )
        ) : (
          formatCount(baseline.count)
        )}
      </Text>
      {wanted ? (
        <Text as="span" type="warning" className="inline-flex items-center">
          <Icon icon={TriangleAlert} size={12} />
        </Text>
      ) : named ? (
        <Text as="span" type="tertiary" className="inline-flex items-center">
          <Icon icon={Calendar} size={12} />
        </Text>
      ) : null}
    </span>
  ) : (
    <span className="inline-flex flex-col items-start">
      <Text
        as="span"
        type={wanted ? "warning" : byPerson ? undefined : "tertiary"}
        weight={wanted || byPerson ? "medium" : undefined}
        className="tabular-nums"
      >
        {baseline.count === null ? (
          wanted ? (
            m.unit_baseline_missing()
          ) : (
            <Absent />
          )
        ) : (
          formatCount(baseline.count)
        )}
      </Text>
      {caption ? (
        <Text as="span" size="xs" type="tertiary" weight="regular">
          {caption}
        </Text>
      ) : null}
    </span>
  );
  if (notes.length === 0) return value;
  return (
    <Tooltip
      title={
        <span className="flex max-w-xs flex-col">
          {notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </span>
      }
    >
      {value}
    </Tooltip>
  );
}
