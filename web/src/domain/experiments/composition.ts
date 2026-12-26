import { denominatorGap } from "./analysis";
import { countsAlike } from "./cell-reading";
import type {
  BaselineGap,
  CompositionChange,
  DesignObservation,
  Exclusion,
  SheetCell,
  SheetRow,
  Statistic,
  Unit,
} from "./read-model";
import { type SummaryMeasure, statistic } from "./statistic";

/** Why a unit adds nothing to a statistic on a day. */
export type Absence =
  | { reason: "excluded"; exclusion: Exclusion }
  /** Neither photographed nor counted by hand. */
  | { reason: "unrecorded" }
  /** Recorded, but nothing answers for every class the measurement counts. */
  | { reason: "unread" }
  /** Counted, on a day that gives this unit no rate because its baseline comes no earlier. */
  | { reason: "before_baseline" }
  | { reason: "no_denominator"; gap: BaselineGap };

type MeasuredCell = Pick<
  SheetCell,
  "reading" | "exclusion" | "rate" | "denominator" | "image" | "manual"
>;

/** What a cell adds to the treatment's statistic, or null when it adds nothing. */
export function cellValue(
  {
    reading,
    exclusion,
    rate,
  }: Pick<MeasuredCell, "reading" | "exclusion" | "rate">,
  measure: SummaryMeasure,
): number | null {
  if (!reading || exclusion) return null;
  return measure === "rate" ? rate : reading.count;
}

/** Null when the cell counts. */
export function cellAbsence(
  cell: MeasuredCell,
  measure: SummaryMeasure,
): Absence | null {
  if (cellValue(cell, measure) !== null) return null;
  if (cell.exclusion) return { reason: "excluded", exclusion: cell.exclusion };
  if (!cell.reading)
    return { reason: cell.image || cell.manual ? "unread" : "unrecorded" };
  const gap = denominatorGap(cell);
  return gap
    ? { reason: "no_denominator", gap }
    : { reason: "before_baseline" };
}

export type NamedUnit = Pick<Unit, "id" | "code">;

export interface AbsentUnit {
  unit: NamedUnit;
  absence: Absence;
}

/**
 * Which units a treatment's statistic rests on, against its last observation with one. A mean over
 * different units can move without any unit changing. `matched` compares the same units on both days.
 */
export interface Composition {
  previousObservation: string;
  previous: Statistic;
  current: Statistic;
  stayed: NamedUnit[];
  /** Counted on the previous day and not on this one, with the reason on this day. */
  left: AbsentUnit[];
  /** Counted on this day and not on the previous one, with the reason on the previous day. */
  joined: AbsentUnit[];
  /** Null when no unit counts on both days. */
  matched: { previous: Statistic; current: Statistic } | null;
}

// A row has one cell per observation, in the same places.
type MeasuredRow = Pick<SheetRow, "unit" | "cells">;
type CountedObservation = Pick<
  DesignObservation,
  "id" | "ordinal" | "numeratorClasses"
>;

/** The places of the observations, from the first day to the last. */
function chronological(
  observations: readonly Pick<CountedObservation, "ordinal">[],
): number[] {
  return observations
    .map((_, at) => at)
    .sort((a, b) => observations[a]!.ordinal - observations[b]!.ordinal);
}

/**
 * For each observation, how many units left and joined since the last day with a value, or null where
 * the same units count, the days count different classes, or there is nothing to compare. `rows` are
 * one treatment's. One pass over the days, as a summary asks for all of them.
 */
export function compositionChanges(
  rows: readonly MeasuredRow[],
  observations: readonly CountedObservation[],
  measure: SummaryMeasure,
): (CompositionChange | null)[] {
  const changes = observations.map((): CompositionChange | null => null);
  let previous: {
    observation: CountedObservation;
    counted: boolean[];
  } | null = null;
  for (const at of chronological(observations)) {
    const observation = observations[at]!;
    const counted = rows.map(
      ({ cells }) => cellValue(cells[at]!, measure) !== null,
    );
    if (!counted.includes(true)) continue;
    if (previous && countsAlike(previous.observation, observation)) {
      const before = previous.counted;
      const left = before.filter((was, unit) => was && !counted[unit]).length;
      const joined = counted.filter((is, unit) => is && !before[unit]).length;
      if (left + joined > 0)
        changes[at] = {
          previousObservation: previous.observation.id,
          left,
          joined,
        };
    }
    previous = { observation, counted };
  }
  return changes;
}

/** Null when nothing counts on this day, nothing did before it, or the two days count different classes. `rows` are one treatment's. */
export function composition(
  rows: readonly MeasuredRow[],
  observations: readonly CountedObservation[],
  observation: CountedObservation,
  measure: SummaryMeasure,
): Composition | null {
  const at = observations.findIndex(({ id }) => id === observation.id);
  if (at < 0) throw new Error(`Unknown observation: ${observation.id}`);
  const days = chronological(observations);
  const earlier = days
    .slice(0, days.indexOf(at))
    .reverse()
    .find((day) =>
      rows.some(({ cells }) => cellValue(cells[day]!, measure) !== null),
    );
  if (earlier === undefined) return null;
  if (!countsAlike(observations[earlier]!, observations[at]!)) return null;
  const stayed: NamedUnit[] = [];
  const left: AbsentUnit[] = [];
  const joined: AbsentUnit[] = [];
  const before: number[] = [];
  const now: number[] = [];
  const matchedBefore: number[] = [];
  const matchedNow: number[] = [];
  for (const row of rows) {
    const unit = { id: row.unit.id, code: row.unit.code };
    const then = row.cells[earlier]!;
    const cell = row.cells[at]!;
    const from = cellValue(then, measure);
    const to = cellValue(cell, measure);
    if (from !== null) before.push(from);
    if (to !== null) now.push(to);
    if (from !== null && to !== null) {
      stayed.push(unit);
      matchedBefore.push(from);
      matchedNow.push(to);
    } else if (from !== null) {
      left.push({ unit, absence: cellAbsence(cell, measure)! });
    } else if (to !== null) {
      joined.push({ unit, absence: cellAbsence(then, measure)! });
    }
  }
  const previous = statistic(before);
  const current = statistic(now);
  if (!previous || !current) return null;
  const from = statistic(matchedBefore);
  const to = statistic(matchedNow);
  return {
    previousObservation: observations[earlier]!.id,
    previous,
    current,
    stayed,
    left,
    joined,
    matched: from && to ? { previous: from, current: to } : null,
  };
}
