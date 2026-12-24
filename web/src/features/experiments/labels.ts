import {
  type DetectionUncertainty,
  LOW_CONFIDENCE_SCORE,
} from "../../domain/detection/uncertainty";
import { countUncertainty } from "../../domain/experiments/analysis";
import type { Absence } from "../../domain/experiments/composition";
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
  Denominator,
  DesignObservation,
  Exclusion,
  ReviewState,
  SheetCell,
  Statistic,
} from "../../domain/experiments/read-model";
import type { ReleaseStamp } from "../../domain/experiments/releases";
import type {
  Experiment,
  ExperimentObservation,
} from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { sameClasses, type Tally } from "../../domain/models/classes";
import { m } from "../../paraglide/messages";
import { formatDay } from "../../ui/Day";
import type { StatusTone } from "../../ui/kit/Status";
import { classLabel, countedClassesLabel } from "../../ui/model-names";
import {
  formatCount,
  formatDecimal,
  formatPercent,
  formatRate,
} from "../../ui/numbers";

export function observationLabel(observation: ExperimentObservation): string {
  return formatDay(observation.observedOn);
}

/** Nobody named the releases the application made itself, so they are named in the reader's language. */
const OWN_RELEASE_LABELS = {
  archived: m.release_label_archived,
  upgraded: m.release_label_upgraded,
} as const satisfies Record<
  Exclude<ReleaseStamp["kind"], "published">,
  () => string
>;

export function releaseName({
  kind,
  label,
}: Pick<ReleaseStamp, "kind" | "label">): string {
  return kind === "published" ? label : OWN_RELEASE_LABELS[kind]();
}

/** Such as "v2 · Submission". */
export function releaseLabel(
  release: Pick<ReleaseStamp, "version" | "kind" | "label">,
): string {
  return m.experiment_facts_joined({
    first: m.release_number({ number: release.version }),
    second: releaseName(release),
  });
}

/** Tells the files of two releases apart from each other and from today's. */
export function releaseFileSuffix(release: ReleaseStamp | null): string {
  return release ? ` v${release.version}` : "";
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

export function formatMeasure(value: number, measure: SummaryMeasure): string {
  return measure === "rate" ? formatRate(value) : formatDecimal(value, 1);
}

/** Such as "82.0% ± 4.2%", or the mean alone for a single unit. */
export function formatStatistic(
  statistic: Statistic,
  measure: SummaryMeasure,
): string {
  const mean = formatMeasure(statistic.mean, measure);
  return statistic.sd === null
    ? mean
    : m.summary_mean_sd({ mean, sd: formatMeasure(statistic.sd, measure) });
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

const classSum = (classes: readonly string[], modelId: string) =>
  classes.map((name) => classLabel(name, modelId)).join(" + ");

/** The whole measurement on one line, such as "germinated ÷ first day (ungerminated + germinated)". */
export function measurementFormula(
  measurement: Measurement,
  modelId: string,
): string {
  const { numeratorClasses } = measurement;
  const numerator = classSum(numeratorClasses, modelId);
  return rateFormula(
    numeratorClasses.length > 1 ? `(${numerator})` : numerator,
    measurement,
    modelId,
  );
}

function rateFormula(
  numerator: string,
  measurement: Measurement,
  modelId: string,
): string {
  switch (measurement.baselineMode) {
    case "measured_day":
      return m.measurement_formula_measured_day({
        numerator,
        denominator: classSum(measurement.denominatorClasses, modelId),
      });
    case "fixed_count":
      return m.measurement_formula_fixed_count({
        numerator,
        count: formatCount(measurement.defaultInitialCount),
      });
    case "same_day":
      return m.measurement_formula_same_day({
        numerator,
        denominator: classSum(measurement.denominatorClasses, modelId),
      });
  }
}

export function countedClasses(
  classes: readonly string[],
  modelId: string,
): string {
  return m.measurement_counted_classes({
    classes: countedClassesLabel(classes, modelId),
  });
}

/** Whether some day counted what the measurement does not say: only in results kept from before. */
export function countsByDay(
  observations: readonly DesignObservation[],
  { numeratorClasses }: Measurement,
): boolean {
  return observations.some(
    (day) => !sameClasses(day.numeratorClasses, numeratorClasses),
  );
}

/** What the numbers of `observations` are: one formula only where every day counts by it. */
export function measureFormula(
  measure: SummaryMeasure,
  { measurement, modelId }: Pick<Experiment, "measurement" | "modelId">,
  observations: readonly DesignObservation[],
): string {
  if (!countsByDay(observations, measurement))
    return measure === "rate"
      ? measurementFormula(measurement, modelId)
      : countedClasses(measurement.numeratorClasses, modelId);
  return measure === "rate"
    ? m.experiment_facts_joined({
        first: m.measurement_by_day(),
        second: rateFormula(m.measurement_day_classes(), measurement, modelId),
      })
    : m.measurement_by_day();
}

/** What a day counted, when that is not what the measurement says. */
export function dayClasses(
  { numeratorClasses }: DesignObservation,
  measurement: Measurement,
  modelId: string,
): string | null {
  return sameClasses(numeratorClasses, measurement.numeratorClasses)
    ? null
    : countedClasses(numeratorClasses, modelId);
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

/**
 * Each class with its count, such as "Germinated 10 → 11 · Ungerminated 39": what changed since
 * `previous`, and the classes in `leading` first.
 */
export function classCountsLabel(
  tally: Tally,
  modelId: string,
  {
    previous = null,
    leading = [],
  }: { previous?: Tally | null; leading?: readonly string[] } = {},
): string {
  return [...new Set([...leading, ...Object.keys(tally)])]
    .filter((name) => Object.hasOwn(tally, name))
    .map((name) => {
      const value = tally[name]!;
      const before =
        previous && Object.hasOwn(previous, name) ? previous[name]! : value;
      return m.class_count({
        class: classLabel(name, modelId),
        count:
          before === value
            ? formatCount(value)
            : m.change_from_to({
                before: formatCount(before),
                after: formatCount(value),
              }),
      });
    })
    .join(" · ");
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

const READING_SOURCE_LABELS = {
  manual: m.experiment_cell_manual,
  review: m.reviewed_label,
  detection: m.workbook_detection,
  fixed: m.measurement_mode_fixed_count,
} as const satisfies Record<NonNullable<Denominator["source"]>, () => string>;

/** What a count or a baseline was read from. */
export function readingSourceLabel(
  source: NonNullable<Denominator["source"]>,
): string {
  return READING_SOURCE_LABELS[source]();
}

/** Why a unit is not in a statistic. */
export function absenceNote(
  absence: Absence,
  observations: readonly ExperimentObservation[],
): string {
  switch (absence.reason) {
    case "excluded": {
      const { exclusion } = absence;
      if (exclusion.reason === "unclear") return m.unclear_photo();
      // An event keeps a unit out from its own day on, which may be an earlier one.
      const day = observations.find(
        (item) => item.id === exclusion.event.observation,
      )!;
      return m.culture_event_at({
        event: cultureEventLabel(exclusion.event.type),
        observation: observationLabel(day),
      });
    }
    case "unrecorded":
      return m.evidence_absent_unrecorded();
    case "unread":
      return m.evidence_absent_unread();
    case "before_baseline":
      return m.evidence_absent_before_baseline();
    case "no_denominator":
      return m.evidence_absent_no_baseline({
        gap: baselineGapLabel(absence.gap),
      });
  }
}

/** What to keep in mind about a day's count, besides whether it is excluded. */
export function readingNotes(
  cell: Pick<
    SheetCell,
    | "reading"
    | "unfoundClasses"
    | "exclusion"
    | "countDrop"
    | "image"
    | "manual"
  >,
  observations: readonly ExperimentObservation[],
  modelId: string,
): string[] {
  const { image, manual, reading, countDrop, unfoundClasses } = cell;
  const uncertainty = countUncertainty(cell, image);
  return [
    ...(unfoundClasses.length
      ? [
          m.experiment_cell_unfound({
            classes: countedClassesLabel(unfoundClasses, modelId),
          }),
        ]
      : []),
    ...(image?.hasPendingAi ? [m.ai_pending_tooltip()] : []),
    ...(countDrop ? [countDropNote(countDrop, observations)] : []),
    ...(uncertainty ? [uncertaintyNote(uncertainty)] : []),
    ...(image?.unclear ? [m.unclear_photo()] : []),
    ...(manual && reading?.source !== "manual"
      ? [m.experiment_cell_manual_unanswered()]
      : []),
  ];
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
