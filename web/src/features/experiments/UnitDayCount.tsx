import {
  EyeOff,
  PencilLine,
  ScanSearch,
  Sparkles,
  TrendingDown,
  TriangleAlert,
} from "lucide-react";
import type { ReactElement } from "react";

import { isDoubtful } from "../../domain/detection/uncertainty";
import { countUncertainty } from "../../domain/experiments/analysis";
import { cultureEventExcludesFromAnalysis } from "../../domain/experiments/culture-events";
import type { SheetCell } from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { cn } from "../../ui/kit/cn";
import { Icon } from "../../ui/kit/Icon";
import { Status } from "../../ui/kit/Status";
import { Text } from "../../ui/kit/Text";
import { Tooltip } from "../../ui/kit/Tooltip";
import { countedClassesLabel } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { sampleStateLabel } from "../corpus/labels";
import {
  countDropNote,
  exclusionLabel,
  exclusionNote,
  uncertaintyNote,
} from "./labels";

export function UnitDayCount({
  modelId,
  observations,
  cell,
  link = (content) => content,
}: {
  modelId: string;
  observations: readonly ExperimentObservation[];
  cell: Pick<
    SheetCell,
    | "reading"
    | "unfoundClasses"
    | "exclusion"
    | "countDrop"
    | "image"
    | "manual"
  >;
  link?: (content: ReactElement) => ReactElement;
}) {
  const { image, manual, reading, exclusion } = cell;
  if (!image && !manual)
    return exclusion
      ? explain(
          [exclusionNote(exclusion)],
          link(
            <Status
              tone={
                exclusion.reason === "event" &&
                !cultureEventExcludesFromAnalysis(exclusion.event.type)
                  ? "neutral"
                  : "warning"
              }
            >
              {exclusionLabel(exclusion)}
            </Status>,
          ),
        )
      : link(<Absent />);
  const warning = cell.unfoundClasses.length
    ? m.experiment_cell_unfound({
        classes: countedClassesLabel(cell.unfoundClasses, modelId),
      })
    : manual && reading?.source !== "manual"
      ? m.experiment_cell_manual_unanswered()
      : null;
  const warningIcon = warning && (
    <Text as="span" type="warning" className="inline-flex items-center">
      <Icon icon={TriangleAlert} size={12} aria-label={warning} />
    </Text>
  );
  const drop = cell.countDrop && countDropNote(cell.countDrop, observations);
  const uncertainty = countUncertainty(cell, image);
  // Flag manual counts that no longer match the observation's counted classes.
  const notes: string[] = [
    ...(exclusion ? [exclusionNote(exclusion)] : []),
    ...(cell.unfoundClasses.length && warning ? [warning] : []),
    ...(image?.hasPendingAi ? [m.ai_pending_tooltip()] : []),
    ...(drop ? [drop] : []),
    ...(uncertainty ? [uncertaintyNote(uncertainty)] : []),
    ...(image?.unclear ? [m.unclear_photo()] : []),
    ...(manual && reading?.source !== "manual"
      ? [m.experiment_cell_manual_unanswered()]
      : []),
  ];
  if (reading) {
    const included = exclusion === null;
    const byPerson = reading.source === "review" || reading.source === "manual";
    if (reading.source === "manual") notes.push(m.experiment_cell_manual());
    else if (reading.source !== "review") {
      notes.push(m.to_review_label());
    }
    // Show at most 1 prioritized indicator inline; full breakdown sits in Tooltip.
    const mark = warningIcon ? (
      warningIcon
    ) : image?.hasPendingAi ? (
      <PendingIndicator />
    ) : drop ? (
      <Text as="span" type="warning" className="inline-flex items-center">
        <Icon icon={TrendingDown} size={12} aria-label={drop} />
      </Text>
    ) : uncertainty && isDoubtful(uncertainty) ? (
      <Text as="span" type="warning" className="inline-flex items-center">
        <Icon
          icon={ScanSearch}
          size={12}
          aria-label={uncertaintyNote(uncertainty)}
        />
      </Text>
    ) : reading.source === "manual" ? (
      <Text as="span" type="tertiary" className="inline-flex items-center">
        <Icon
          icon={PencilLine}
          size={12}
          aria-label={m.experiment_cell_manual()}
        />
      </Text>
    ) : image?.unclear ? (
      <Text as="span" type="tertiary" className="inline-flex items-center">
        <Icon icon={EyeOff} size={12} aria-label={m.unclear_label()} />
      </Text>
    ) : null;
    return explain(
      notes,
      link(
        <Text
          as="span"
          type={!included ? "tertiary" : byPerson ? undefined : "secondary"}
          weight={byPerson && included ? "medium" : undefined}
          className={cn(
            "inline-flex items-center justify-end gap-1 whitespace-nowrap tabular-nums",
            !included && "line-through",
          )}
        >
          {mark}
          {formatCount(reading.count)}
        </Text>,
      ),
    );
  }
  if (warning || !image)
    return explain(
      notes,
      link(
        <span className="inline-flex items-center justify-end gap-1">
          {warningIcon}
          <Absent />
        </span>,
      ),
    );
  if (image.state === "failed") {
    return explain(
      [...notes, ...(image.error ? [image.error] : [])],
      link(
        <span className="inline-flex items-center justify-end gap-1">
          {image.hasPendingAi ? <PendingIndicator /> : null}
          <Status tone="error">{m.failed_label()}</Status>
        </span>,
      ),
    );
  }
  const waitingNote =
    image.state === "unread"
      ? sampleStateLabel("unread")
      : m.experiment_cell_waiting();
  return explain(
    [...notes, waitingNote],
    link(
      <span className="inline-flex items-center justify-end gap-1">
        {image.hasPendingAi ? <PendingIndicator /> : null}
        <Status tone={image.state === "unread" ? "neutral" : "info"}>
          {image.state === "unread"
            ? sampleStateLabel("unread")
            : m.experiment_cell_queued_short()}
        </Status>
      </span>,
    ),
  );
}

function PendingIndicator() {
  return (
    <Text as="span" type="warning" className="inline-flex items-center">
      <Icon icon={Sparkles} size={12} aria-label={m.ai_pending_tooltip()} />
    </Text>
  );
}

function explain(notes: readonly string[], control: ReactElement) {
  if (notes.length === 0) return control;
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
      {control}
    </Tooltip>
  );
}
