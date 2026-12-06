import {
  EyeOff,
  ImageIcon,
  PencilLine,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import type { ReactElement } from "react";

import type { SheetCell } from "../../domain/experiments/read-model";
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
import { exclusionLabel, exclusionNote } from "./labels";

export function UnitDayCount({
  modelId,
  cell,
  link = (content) => content,
}: {
  modelId: string;
  cell: Pick<
    SheetCell,
    "reading" | "unfoundClasses" | "exclusion" | "image" | "manual"
  >;
  link?: (content: ReactElement) => ReactElement;
}) {
  const { image, manual, reading, exclusion } = cell;
  if (!image && !manual)
    return exclusion
      ? explain(
          [exclusionNote(exclusion)],
          link(<Status tone="warning">{exclusionLabel(exclusion)}</Status>),
        )
      : link(<Absent />);
  const warning = cell.unfoundClasses.length
    ? m.experiment_cell_unfound({
        classes: countedClassesLabel(cell.unfoundClasses, modelId),
      })
    : manual && reading?.source !== "manual"
      ? m.experiment_cell_manual_unanswered()
      : null;
  const indicator = warning && (
    <Icon icon={TriangleAlert} size={14} aria-label={warning} />
  );
  // Flag manual counts that no longer match the observation's counted classes.
  const notes: string[] = [
    ...(exclusion ? [exclusionNote(exclusion)] : []),
    ...(cell.unfoundClasses.length && warning ? [warning] : []),
    ...(image?.hasPendingAi ? [m.ai_pending_tooltip()] : []),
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
    return explain(
      notes,
      link(
        <Text
          as="span"
          type={!included ? "quaternary" : byPerson ? undefined : "tertiary"}
          weight={byPerson ? "medium" : undefined}
          className={cn(
            "inline-flex items-center gap-1 tabular-nums",
            !included && "line-through",
          )}
        >
          {formatCount(reading.count)}
          {indicator}
          {reading.source === "manual" ? (
            <Icon
              icon={PencilLine}
              size={12}
              aria-label={m.experiment_cell_manual()}
            />
          ) : null}
          {image?.hasPendingAi ? <PendingIndicator /> : null}
          {image?.unclear ? (
            <Icon icon={EyeOff} size={12} aria-label={m.unclear_label()} />
          ) : null}
        </Text>,
      ),
    );
  }
  if (warning || !image)
    return explain(
      notes,
      link(
        <Text as="span" type="warning">
          {indicator}
        </Text>,
      ),
    );
  if (image.state === "failed") {
    return explain(
      [...notes, ...(image.error ? [image.error] : [])],
      link(
        <Status tone="error">
          {m.failed_label()}
          {image.hasPendingAi ? <PendingIndicator /> : null}
        </Status>,
      ),
    );
  }
  const waiting =
    image.state === "unread"
      ? sampleStateLabel("unread")
      : m.experiment_cell_waiting();
  return explain(
    [...notes, waiting],
    link(
      <Text as="span" type="tertiary">
        <Icon
          icon={ImageIcon}
          size={14}
          aria-label={waiting}
          className="align-middle"
        />
        {image.hasPendingAi ? <PendingIndicator /> : null}
      </Text>,
    ),
  );
}

function PendingIndicator() {
  return (
    <Text as="span" type="warning">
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
