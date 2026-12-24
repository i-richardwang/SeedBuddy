import { Calendar, Pencil, TriangleAlert } from "lucide-react";

import type { UnitBaseline } from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { Button } from "../../ui/kit/Button";
import { cn } from "../../ui/kit/cn";
import { Icon } from "../../ui/kit/Icon";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { baselineGapLabel, observationLabel } from "./labels";

export function UnitBaselineValue({
  baseline,
  observations,
  compact = false,
  onClick,
}: {
  baseline: UnitBaseline | null;
  observations: readonly ExperimentObservation[];
  /** Single-line presentation for dense table cells; moves date & gap detail to Tooltip. */
  compact?: boolean;
  /** Makes the value a control that opens the unit's denominator setting. */
  onClick?: () => void;
}) {
  const absent =
    !baseline ||
    (baseline.count === null && !baseline.wanted && !baseline.named);
  const observation = baseline
    ? observations.find((item) => item.id === baseline.observation)
    : undefined;
  const day = observation ? observationLabel(observation) : "";
  const named = baseline?.named ?? false;
  const wanted = baseline?.wanted ?? false;
  const fixed = baseline?.source === "fixed";
  // A person's own work on this unit stands out from what a model or the experiment supplies.
  const byPerson = fixed
    ? named
    : baseline?.source === "review" || baseline?.source === "manual";
  const setLabel = fixed
    ? m.unit_initial_count_set_tooltip()
    : m.unit_baseline_set_tooltip();
  const caption =
    !absent && baseline.gap !== null
      ? m.unit_baseline_gap_on({ day, gap: baselineGapLabel(baseline.gap) })
      : !absent && named
        ? fixed
          ? m.unit_initial_count_named()
          : day
        : null;
  const notes = absent
    ? []
    : [
        ...(compact && caption ? [caption] : []),
        ...(wanted ? [m.unit_baseline_wanted()] : []),
        ...(named && !fixed ? [m.unit_baseline_named({ day })] : []),
      ];
  const value = absent ? (
    <Absent />
  ) : compact ? (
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
          <Icon icon={fixed ? Pencil : Calendar} size={12} />
        </Text>
      ) : null}
    </span>
  ) : (
    <span className="inline-flex min-w-0 flex-col items-start">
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
  // The value stays the control's name; the hidden suffix says what pressing it does.
  const action = <span className="sr-only"> {setLabel}</span>;
  const content = onClick ? (
    compact ? (
      <TextLink
        className={cn(
          "inline-flex w-full items-center justify-end",
          (absent || (baseline.count === null && !wanted)) &&
            "hover:no-underline",
        )}
        render={<button type="button" onClick={onClick} />}
      >
        {value}
        {action}
      </TextLink>
    ) : (
      <Button
        flush="start"
        type="text"
        className="h-auto max-w-full py-1 text-start whitespace-normal"
        onClick={onClick}
      >
        {value}
        {action}
      </Button>
    )
  ) : (
    value
  );
  const tooltipNotes = notes.length > 0 ? notes : onClick ? [setLabel] : [];
  if (tooltipNotes.length === 0) return content;
  return (
    <Tooltip
      title={
        <span className="flex max-w-xs flex-col">
          {tooltipNotes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </span>
      }
    >
      {content}
    </Tooltip>
  );
}
