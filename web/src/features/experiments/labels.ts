import {
  type DetectionUncertainty,
  LOW_CONFIDENCE_SCORE,
} from "../../domain/detection/uncertainty";
import type {
  CultureEventRefusal,
  CultureEventType,
} from "../../domain/experiments/culture-events";
import type {
  BaselineGap,
  CountDrop,
  Exclusion,
  ReviewState,
} from "../../domain/experiments/read-model";
import type { ExperimentObservation } from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/summary";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import type { StatusTone } from "../../ui/kit/Status";
import { formatPercent, formatRate } from "../../ui/numbers";

export function observationLabel(observation: ExperimentObservation): string {
  return formatDay(observation.observedOn);
}

const CULTURE_EVENT_LABELS = {
  contaminated: m.culture_event_contaminated,
  nonviable: m.culture_event_nonviable,
  discarded: m.culture_event_discarded,
  harvested: m.culture_event_harvested,
  missing: m.culture_event_missing,
} as const satisfies Record<CultureEventType, () => string>;

export function cultureEventLabel(type: CultureEventType): string {
  return CULTURE_EVENT_LABELS[type]();
}

const CULTURE_EVENT_REFUSAL_LABELS = {
  recorded: m.culture_event_refusal_recorded,
  already_left: m.culture_event_refusal_already_left,
  left_before: m.culture_event_refusal_left_before,
  later_records: m.culture_event_refusal_later_records,
} as const satisfies Record<CultureEventRefusal, () => string>;

export function cultureEventRefusalLabel(reason: CultureEventRefusal): string {
  return CULTURE_EVENT_REFUSAL_LABELS[reason]();
}

const IMAGE_REVIEW_LABELS = {
  reviewed: { tone: "success", label: m.reviewed_label },
  unreviewed: { tone: "neutral", label: m.to_review_label },
} as const satisfies Record<
  ReviewState,
  { tone: StatusTone; label: () => string }
>;

export function imageReviewLabel(value: ReviewState): string {
  return IMAGE_REVIEW_LABELS[value].label();
}

export function imageReviewTone(value: ReviewState): StatusTone {
  return IMAGE_REVIEW_LABELS[value].tone;
}

const SUMMARY_MEASURE_LABELS = {
  rate: m.summary_measure_rate,
  count: m.summary_measure_count,
} as const satisfies Record<SummaryMeasure, () => string>;

export function summaryMeasureLabel(measure: SummaryMeasure): string {
  return SUMMARY_MEASURE_LABELS[measure]();
}

export function exclusionNote(exclusion: Exclusion): string {
  return exclusion.reason === "unclear"
    ? m.experiment_cell_excluded_unclear()
    : m.experiment_cell_excluded_event({
        event: cultureEventLabel(exclusion.event.type),
      });
}

export function exclusionLabel(exclusion: Exclusion): string {
  return exclusion.reason === "event"
    ? cultureEventLabel(exclusion.event.type)
    : m.unclear_label();
}

const BASELINE_GAP_LABELS = {
  zero: m.unit_baseline_gap_zero,
  unread: m.unit_baseline_gap_unread,
  unclear: m.unit_baseline_gap_unclear,
  event: m.unit_baseline_gap_event,
} as const satisfies Record<BaselineGap, () => string>;

export function baselineGapLabel(gap: BaselineGap): string {
  return BASELINE_GAP_LABELS[gap]();
}

export function countDropNote(
  { previousCount, previousObservation }: CountDrop,
  observations: readonly ExperimentObservation[],
): string {
  const previous = observations.find((day) => day.id === previousObservation)!;
  return m.unit_count_drop({
    count: previousCount,
    day: observationLabel(previous),
  });
}

export function uncertaintyNote({
  boxes,
  lowConfidenceCount,
  minScore,
}: DetectionUncertainty): string {
  return m.unit_low_confidence({
    low: lowConfidenceCount,
    boxes,
    threshold: formatPercent(LOW_CONFIDENCE_SCORE),
    lowest: formatRate(minScore),
  });
}
