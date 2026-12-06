import { z } from "zod";

import { timestampSchema } from "../time";
import {
  type CalendarDay,
  type ExperimentObservation,
  experimentIdSchema,
  observationIdSchema,
  unitCodeSchema,
  unitIdSchema,
  unitSelectionSchema,
} from "./schema";

export const CULTURE_EVENT_TYPES = [
  "contaminated",
  "nonviable",
  "discarded",
  "harvested",
  "missing",
] as const;

export type CultureEventType = (typeof CULTURE_EVENT_TYPES)[number];

const cultureEventTypeSchema = z.enum(CULTURE_EVENT_TYPES);

const cultureEventIdSchema = z.uuid();

export const cultureEventSchema = z.strictObject({
  id: cultureEventIdSchema,
  type: cultureEventTypeSchema,
  observation: observationIdSchema,
  recordedAt: timestampSchema,
});

export type CultureEvent = z.infer<typeof cultureEventSchema>;

export const cultureEventsRequestSchema = z.strictObject({
  experiment: experimentIdSchema,
  units: unitSelectionSchema,
  type: cultureEventTypeSchema,
  observation: observationIdSchema,
});

export type CultureEventsRequest = z.infer<typeof cultureEventsRequestSchema>;

export const CULTURE_EVENT_REFUSALS = [
  "recorded",
  "already_left",
  "left_before",
  "later_records",
] as const;

export type CultureEventRefusal = (typeof CULTURE_EVENT_REFUSALS)[number];

export const cultureEventsResultSchema = z.strictObject({
  recorded: z.array(
    z.strictObject({ unit: unitIdSchema, event: cultureEventSchema }),
  ),
  // Populated only for treatment-level selections; explicit unit lists reject on conflict.
  passedOver: z.array(
    z.strictObject({
      unit: unitIdSchema,
      code: unitCodeSchema,
      reason: z.enum(CULTURE_EVENT_REFUSALS),
    }),
  ),
});

export type CultureEventsResult = z.infer<typeof cultureEventsResultSchema>;

export const cultureEventRefSchema = z.strictObject({
  experiment: experimentIdSchema,
  event: cultureEventIdSchema,
});

export type CultureEventRef = z.infer<typeof cultureEventRefSchema>;

export type ObservationOrdinals = ReadonlyMap<string, number>;

export function observationOrdinals(
  observations: readonly { id: string; ordinal: number }[],
): ObservationOrdinals {
  return new Map(observations.map((item) => [item.id, item.ordinal]));
}

export function observationOrdinal(
  ordinals: ObservationOrdinals,
  observation: string,
): number {
  const ordinal = ordinals.get(observation);
  if (ordinal === undefined) {
    throw new Error(`Unknown observation: ${observation}`);
  }
  return ordinal;
}

interface CultureEventKind {
  terminal: boolean;
  excludesFromAnalysis: boolean;
}

const CULTURE_EVENT_KINDS: Record<CultureEventType, CultureEventKind> = {
  contaminated: {
    terminal: false,
    excludesFromAnalysis: true,
  },
  nonviable: {
    terminal: false,
    excludesFromAnalysis: false,
  },
  discarded: {
    terminal: true,
    excludesFromAnalysis: true,
  },
  harvested: {
    terminal: true,
    excludesFromAnalysis: false,
  },
  missing: {
    terminal: true,
    excludesFromAnalysis: true,
  },
};

export function cultureEventIsTerminal(type: CultureEventType): boolean {
  return CULTURE_EVENT_KINDS[type].terminal;
}

export const TERMINAL_CULTURE_EVENT_TYPES: readonly CultureEventType[] =
  CULTURE_EVENT_TYPES.filter(cultureEventIsTerminal);

export function cultureEventExcludesFromAnalysis(
  type: CultureEventType,
): boolean {
  return CULTURE_EVENT_KINDS[type].excludesFromAnalysis;
}

function eventOrdinal(
  event: CultureEvent,
  ordinals: ObservationOrdinals,
): number {
  return observationOrdinal(ordinals, event.observation);
}

export function unitLeftOn(
  events: readonly CultureEvent[],
  observations: readonly ExperimentObservation[],
): CalendarDay | null {
  const exit = events.find((event) => cultureEventIsTerminal(event.type));
  if (!exit) return null;
  const observation = observations.find((item) => item.id === exit.observation);
  if (!observation) throw new Error(`Unknown observation: ${exit.observation}`);
  return observation.observedOn;
}

// Terminal events take effect after their observation day (inclusive on leftOn).
export function onBenchOn(
  leftOn: CalendarDay | null,
  day: CalendarDay,
): boolean {
  return leftOn === null || day <= leftOn;
}

export function unitIsOnBench(
  events: readonly CultureEvent[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
): boolean {
  return onBenchOn(unitLeftOn(events, observations), observation.observedOn);
}

export interface UnitRecords {
  events: readonly CultureEvent[];
  // Observation IDs that have a photograph or manual reading.
  recorded: readonly string[];
}

export function cultureEventRefusal(
  unit: UnitRecords,
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
  type: CultureEventType,
): CultureEventRefusal | null {
  const { events } = unit;
  const leaves = cultureEventIsTerminal(type);
  if (
    events.some(
      (event) => event.observation === observation.id && event.type === type,
    )
  )
    return "recorded";
  if (leaves && events.some((event) => cultureEventIsTerminal(event.type)))
    return "already_left";
  if (!unitIsOnBench(events, observations, observation)) return "left_before";
  if (leaves && hasRecordsAfter(unit, observations, observation))
    return "later_records";
  return null;
}

export function hasRecordsAfter(
  unit: UnitRecords,
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
): boolean {
  const later = new Set(
    observations
      .filter((day) => day.ordinal > observation.ordinal)
      .map((day) => day.id),
  );
  return [
    ...unit.recorded,
    ...unit.events.map((event) => event.observation),
  ].some((recorded) => later.has(recorded));
}

// Earliest event excluding this unit on `observation`: excluding events apply
// starting on their own ordinal; terminal events apply on subsequent ordinals.
export function excludingEvent(
  events: readonly CultureEvent[],
  observation: ExperimentObservation,
  ordinals: ObservationOrdinals,
): CultureEvent | null {
  return events.reduce<CultureEvent | null>((decided, event) => {
    const ordinal = eventOrdinal(event, ordinals);
    const excludes =
      (cultureEventExcludesFromAnalysis(event.type) &&
        ordinal <= observation.ordinal) ||
      (cultureEventIsTerminal(event.type) && ordinal < observation.ordinal);
    if (!excludes) return decided;
    if (!decided) return event;
    const order = ordinal - eventOrdinal(decided, ordinals);
    return order < 0 || (order === 0 && compareSameDay(event, decided) > 0)
      ? event
      : decided;
  }, null);
}

function compareSameDay(a: CultureEvent, b: CultureEvent) {
  return (
    Number(cultureEventIsTerminal(a.type)) -
      Number(cultureEventIsTerminal(b.type)) ||
    a.recordedAt.localeCompare(b.recordedAt) ||
    a.id.localeCompare(b.id)
  );
}

// A terminal status takes precedence over other events recorded that day.
export function latestCultureEvent(
  events: readonly CultureEvent[],
  ordinals: ObservationOrdinals,
): CultureEvent | null {
  return events.reduce<CultureEvent | null>((latest, event) => {
    if (!latest) return event;
    const byObservation =
      eventOrdinal(event, ordinals) - eventOrdinal(latest, ordinals);
    if (byObservation !== 0) return byObservation > 0 ? event : latest;
    return compareSameDay(event, latest) > 0 ? event : latest;
  }, null);
}
