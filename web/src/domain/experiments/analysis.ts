import { cellReading, type EvidenceDay, unfoundClasses } from "./cell-reading";
import {
  type CultureEvent,
  excludingEvent,
  type ObservationOrdinals,
  observationOrdinals,
} from "./culture-events";
import type {
  BaselineDay,
  BaselineGap,
  CellReading,
  Exclusion,
  UnitBaseline,
} from "./read-model";
import type { Experiment, ExperimentObservation } from "./schema";

export interface AnalysisFrame {
  ordinals: ObservationOrdinals;
  experiment: Pick<Experiment, "countsUnclear">;
}

export function analysisFrame(
  experiment: AnalysisFrame["experiment"],
  observations: readonly ExperimentObservation[],
): AnalysisFrame {
  return { ordinals: observationOrdinals(observations), experiment };
}

export interface DayAnalysis {
  unfoundClasses: string[];
  reading: CellReading | null;
  exclusion: Exclusion | null;
}

export interface RatedDay extends DayAnalysis {
  rate: number | null;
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
  { ordinals, experiment }: AnalysisFrame,
  counting: Pick<ExperimentObservation, "countedClasses"> = day.observation,
): DayAnalysis {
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

// Evaluate a day as a baseline over the first observation's countedClasses.
function dayBaseline(
  events: readonly CultureEvent[],
  day: EvidenceDay,
  first: ExperimentObservation,
  frame: AnalysisFrame,
): BaselineDay {
  const { reading, exclusion } = dayAnalysis(events, day, frame, first);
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

export function baselineDays(
  events: readonly CultureEvent[],
  days: readonly EvidenceDay[],
  frame: AnalysisFrame,
): Map<string, BaselineDay> {
  const first = firstObservation(days.map((day) => day.observation));
  return new Map(
    first
      ? days.map((day) => [
          day.observation.id,
          dayBaseline(events, day, first, frame),
        ])
      : [],
  );
}

// Only later observations can use this denominator.
export function unitAnalysis(
  unit: { events: readonly CultureEvent[]; baseline: string | null },
  days: readonly EvidenceDay[],
  frame: AnalysisFrame,
): UnitAnalysis {
  const first = firstObservation(days.map((day) => day.observation));
  if (!first) return { days: [], baseline: null };
  const named = days.find(
    ({ observation }) => observation.id === (unit.baseline ?? first.id),
  );
  if (!named) throw new Error(`Unknown observation: ${unit.baseline}`);
  const over = dayBaseline(unit.events, named, first, frame);
  const analysed = days.map((day) => {
    const analysis = dayAnalysis(unit.events, day, frame);
    const rated =
      analysis.reading !== null &&
      analysis.exclusion === null &&
      day.observation.ordinal > named.observation.ordinal;
    return { analysis, rated };
  });
  return {
    days: analysed.map(({ analysis, rated }) => ({
      ...analysis,
      rate: rated && over.count ? analysis.reading!.count / over.count : null,
    })),
    baseline: {
      ...over,
      named: unit.baseline !== null,
      wanted: !over.count && analysed.some(({ rated }) => rated),
    },
  };
}
