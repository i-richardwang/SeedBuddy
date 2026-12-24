import type { DetectionUncertainty } from "../detection/uncertainty";
import { sameClasses } from "../models/classes";
import { cellReading, type EvidenceDay, unfoundClasses } from "./cell-reading";
import {
  type CultureEvent,
  excludingEvent,
  type ObservationOrdinals,
  observationOrdinals,
} from "./culture-events";
import {
  type Counting,
  denominatorCounting,
  numeratorCounting,
} from "./measurement";
import type {
  BaselineGap,
  CountDrop,
  Denominator,
  ObservationImageCell,
  RatedDay,
  Unit,
  UnitBaseline,
} from "./read-model";
import type { Experiment, ExperimentObservation } from "./schema";

/** What each day counted before an experiment had one measurement, by observation. */
export type LegacyDayClasses = ReadonlyMap<string, readonly string[]>;

export interface AnalysisFrame {
  ordinals: ObservationOrdinals;
  experiment: Pick<Experiment, "countsUnclear" | "measurement">;
  /** Only for keeping results from before one measurement. Its denominator is the first day's. */
  legacyDayClasses?: LegacyDayClasses;
}

export function analysisFrame(
  experiment: AnalysisFrame["experiment"],
  observations: readonly ExperimentObservation[],
  legacyDayClasses?: LegacyDayClasses,
): AnalysisFrame {
  return {
    ordinals: observationOrdinals(observations),
    experiment,
    ...(legacyDayClasses && { legacyDayClasses }),
  };
}

export type DayAnalysis = Pick<
  RatedDay,
  "reading" | "unfoundClasses" | "exclusion"
>;

function dayCounting(
  day: string,
  { experiment, legacyDayClasses }: AnalysisFrame,
): Counting {
  const classes = legacyDayClasses?.get(day);
  return classes
    ? { classes, answers: classes }
    : numeratorCounting(experiment.measurement);
}

export interface UnitAnalysis {
  days: RatedDay[];
  baseline: UnitBaseline | null;
}

export function firstObservation(
  observations: readonly ExperimentObservation[],
): ExperimentObservation | null {
  return observations.reduce<ExperimentObservation | null>(
    (first, observation) =>
      first === null || observation.ordinal < first.ordinal
        ? observation
        : first,
    null,
  );
}

// Event exclusions take precedence over unclear-image exclusions; manual counts override unclear images.
export function dayAnalysis(
  events: readonly CultureEvent[],
  day: EvidenceDay,
  frame: AnalysisFrame,
  counting: Counting = dayCounting(day.observation.id, frame),
): DayAnalysis {
  const { ordinals, experiment } = frame;
  const reading = cellReading(day, counting);
  const evidence = {
    reading,
    unfoundClasses: reading ? [] : unfoundClasses(day.image, counting),
  };
  const event = excludingEvent(events, day.observation, ordinals);
  if (event) return { ...evidence, exclusion: { reason: "event", event } };
  const unclear =
    !experiment.countsUnclear &&
    day.image?.unclear === true &&
    reading?.source !== "manual";
  return { ...evidence, exclusion: unclear ? { reason: "unclear" } : null };
}

function dayDenominator(
  events: readonly CultureEvent[],
  day: EvidenceDay,
  frame: AnalysisFrame,
  counting: Counting,
): Denominator {
  const { reading, exclusion } = dayAnalysis(events, day, frame, counting);
  const gap: BaselineGap | null =
    exclusion?.reason ??
    (!reading ? "unread" : reading.count === 0 ? "zero" : null);
  return {
    observation: day.observation.id,
    count: exclusion ? null : (reading?.count ?? null),
    source: exclusion ? null : (reading?.source ?? null),
    gap,
  };
}

/** What each day of a unit would give as its denominator. Empty when nothing is counted for one. */
export function denominatorDays(
  events: readonly CultureEvent[],
  days: readonly EvidenceDay[],
  frame: AnalysisFrame,
): Map<string, Denominator> {
  const counting = denominatorCounting(frame.experiment.measurement);
  return new Map(
    counting
      ? days.map((day) => [
          day.observation.id,
          dayDenominator(events, day, frame, counting),
        ])
      : [],
  );
}

// Seeds leave this class as they germinate, so its count falls without anything being wrong.
const fallsNaturally = (classes: readonly string[]) =>
  classes.includes("ungerminated") && !classes.includes("germinated");

/** The valid days that count fewer than the valid day before them, over the same classes. */
function countDrops(
  days: readonly {
    observation: ExperimentObservation;
    analysis: DayAnalysis;
  }[],
  frame: AnalysisFrame,
): Map<string, CountDrop> {
  const drops = new Map<string, CountDrop>();
  let previous: (CountDrop & { classes: readonly string[] }) | null = null;
  for (const { observation, analysis } of [...days].sort(
    (a, b) => a.observation.ordinal - b.observation.ordinal,
  )) {
    if (!analysis.reading || analysis.exclusion) continue;
    const { count } = analysis.reading;
    const { classes } = dayCounting(observation.id, frame);
    if (
      previous &&
      count < previous.previousCount &&
      sameClasses(classes, previous.classes) &&
      !fallsNaturally(classes)
    )
      drops.set(observation.id, {
        previousCount: previous.previousCount,
        previousObservation: previous.previousObservation,
      });
    previous = {
      previousCount: count,
      previousObservation: observation.id,
      classes,
    };
  }
  return drops;
}

/** How sure the detection behind an analyzed count was, when some of its boxes scored low. */
export function countUncertainty(
  { reading, exclusion }: Pick<DayAnalysis, "reading" | "exclusion">,
  image: Pick<ObservationImageCell, "uncertainty"> | null,
): DetectionUncertainty | null {
  return reading?.source === "detection" &&
    exclusion === null &&
    image?.uncertainty?.lowConfidenceCount
    ? image.uncertainty
    : null;
}

type UnitSetup = Pick<Unit, "events" | "baseline" | "initialCount">;

/** The one denominator a unit's days share, where the measurement gives them one. */
function sharedDenominator(
  unit: UnitSetup,
  days: readonly EvidenceDay[],
  frame: AnalysisFrame,
): { over: Denominator; named: boolean; after: number } | null {
  const { measurement } = frame.experiment;
  switch (measurement.baselineMode) {
    case "same_day":
      return null;
    case "fixed_count":
      return {
        over: {
          observation: null,
          count: unit.initialCount ?? measurement.defaultInitialCount,
          source: "fixed",
          gap: null,
        },
        named: unit.initialCount !== null,
        after: 0,
      };
    case "measured_day": {
      const first = firstObservation(days.map((day) => day.observation));
      if (!first) return null;
      const id = unit.baseline ?? first.id;
      const day = days.find(({ observation }) => observation.id === id);
      if (!day) throw new Error(`Unknown observation: ${id}`);
      return {
        over: dayDenominator(
          unit.events,
          day,
          frame,
          denominatorCounting(measurement),
        ),
        named: unit.baseline !== null,
        after: day.observation.ordinal,
      };
    }
  }
}

export function unitAnalysis(
  unit: UnitSetup,
  days: readonly EvidenceDay[],
  frame: AnalysisFrame,
): UnitAnalysis {
  const shared = sharedDenominator(unit, days, frame);
  const own = shared ? null : denominatorDays(unit.events, days, frame);
  const analysed = days.map((day) => {
    const { observation } = day;
    const analysis = dayAnalysis(unit.events, day, frame);
    // A baseline day supplies the denominator, so only the days after it have a rate.
    const denominator = shared
      ? observation.ordinal > shared.after
        ? shared.over
        : null
      : (own?.get(observation.id) ?? null);
    return { observation, analysis, denominator };
  });
  const drops = countDrops(analysed, frame);
  const rated = analysed.map(({ observation, analysis, denominator }) => ({
    ...analysis,
    denominator,
    rate:
      analysis.reading && !analysis.exclusion && denominator?.count
        ? analysis.reading.count / denominator.count
        : null,
    countDrop: drops.get(observation.id) ?? null,
  }));
  return {
    days: rated,
    baseline: shared && {
      ...shared.over,
      named: shared.named,
      wanted: rated.some((day) => denominatorGap(day) !== null),
    },
  };
}

/** Why a valid count has no rate, on a day that would have one. */
export function denominatorGap({
  reading,
  exclusion,
  denominator,
}: Pick<
  RatedDay,
  "reading" | "exclusion" | "denominator"
>): BaselineGap | null {
  return reading && !exclusion ? (denominator?.gap ?? null) : null;
}
