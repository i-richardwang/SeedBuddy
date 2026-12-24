import { onBenchOn } from "./culture-events";
import type { PhotoSlot } from "./read-model";
import type { CalendarDay } from "./schema";

/** The units photographed one after another on an observation. */
export interface CaptureRound {
  units: PhotoSlot[];
  taken: number;
  /** Still without a photograph, in order. */
  waiting: PhotoSlot[];
}

/** A unit that left the bench that very day can still be photographed, but is not waited for. */
export function captureRound(
  slots: readonly PhotoSlot[],
  day: CalendarDay,
  treatment?: string,
): CaptureRound {
  const units = slots.filter(
    (slot) =>
      onBenchOn(slot.leftOn, day) &&
      (treatment === undefined || slot.treatment === treatment),
  );
  return {
    units,
    taken: units.filter((slot) => slot.photo !== null).length,
    waiting: units.filter((slot) => slot.photo === null && slot.leftOn !== day),
  };
}

/** The next unit without a photograph after `current`, coming back to those skipped before it. */
export function nextToCapture(
  { units, waiting }: CaptureRound,
  current: string,
): PhotoSlot | null {
  const from = units.findIndex((slot) => slot.id === current);
  const others = waiting.filter((slot) => slot.id !== current);
  return others.find((slot) => units.indexOf(slot) > from) ?? others[0] ?? null;
}
