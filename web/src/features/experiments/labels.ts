import {
  type DetectionUncertainty,
  LOW_CONFIDENCE_SCORE,
} from "../../domain/detection/uncertainty";
import type {
  CultureEventRefusal,
  CultureEventType,
} from "../../domain/experiments/culture-events";
import type {
  BaselineMode,
  Measurement,
  RateKind,
} from "../../domain/experiments/measurement";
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
import { classLabel } from "../../ui/model-names";
import { formatCount, formatPercent, formatRate } from "../../ui/numbers";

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

const RATE_LABELS = {
  rate: m.summary_measure_rate,
  visible_proportion: m.visible_proportion_label,
} as const satisfies Record<RateKind, () => string>;

/** Every place that shows a rate names it here, so the two kinds never pass for each other. */
export function rateLabel(kind: RateKind): string {
  return RATE_LABELS[kind]();
}

export function summaryMeasureLabel(
  measure: SummaryMeasure,
  kind: RateKind,
): string {
  return measure === "rate" ? rateLabel(kind) : m.summary_measure_count();
}

const BASELINE_MODE_LABELS = {
  measured_day: {
    label: m.measurement_mode_measured_day,
    description: m.measurement_mode_measured_day_description,
  },
  fixed_count: {
    label: m.measurement_mode_fixed_count,
    description: m.measurement_mode_fixed_count_description,
  },
  same_day: {
    label: m.visible_proportion_label,
    description: m.measurement_mode_same_day_description,
  },
} as const satisfies Record<
  BaselineMode,
  { label: () => string; description: () => string }
>;

export function baselineModeLabel(mode: BaselineMode): string {
  return BASELINE_MODE_LABELS[mode].label();
}

export function baselineModeDescription(mode: BaselineMode): string {
  return BASELINE_MODE_LABELS[mode].description();
}

/** The whole measurement on one line, such as "germinated ÷ first day (ungerminated + germinated)". */
export function measurementFormula(
  measurement: Measurement,
  modelId: string,
): string {
  const sum = (classes: readonly string[]) =>
    classes.map((name) => classLabel(name, modelId)).join(" + ");
  const { numeratorClasses } = measurement;
  const numerator =
    numeratorClasses.length > 1
      ? `(${sum(numeratorClasses)})`
      : sum(numeratorClasses);
  switch (measurement.baselineMode) {
    case "measured_day":
      return m.measurement_formula_measured_day({
        numerator,
        denominator: sum(measurement.denominatorClasses),
      });
    case "fixed_count":
      return m.measurement_formula_fixed_count({
        numerator,
        count: formatCount(measurement.defaultInitialCount),
      });
    case "same_day":
      return m.measurement_formula_same_day({
        numerator,
        denominator: sum(measurement.denominatorClasses),
      });
  }
}

const RATE_NOTES = {
  measured_day: m.summary_note_measured_day,
  fixed_count: m.summary_note_fixed_count,
  same_day: m.summary_note_same_day,
} as const satisfies Record<BaselineMode, () => string>;

/** How to read the experiment's rates, for the summary and the exported workbook. */
export function rateNote(mode: BaselineMode): string {
  return RATE_NOTES[mode]();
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
