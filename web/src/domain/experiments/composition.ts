import { denominatorGap } from "./analysis";
import type {
  BaselineGap,
  Exclusion,
  SheetCell,
  SheetRow,
  Statistic,
  Unit,
} from "./read-model";
import type { ExperimentObservation } from "./schema";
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

type MeasuredRow = Pick<SheetRow, "unit" | "cells">;

function cellOn({ cells }: MeasuredRow, observation: string): SheetCell {
  const cell = cells.find((item) => item.observation === observation);
  if (!cell) throw new Error(`Unknown observation: ${observation}`);
  return cell;
}

/** The last day before this one on which any of the units has a value. */
function previousMeasured(
  rows: readonly MeasuredRow[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
  measure: SummaryMeasure,
): ExperimentObservation | null {
  return observations.reduce<ExperimentObservation | null>(
    (latest, day) =>
      day.ordinal < observation.ordinal &&
      (latest === null || day.ordinal > latest.ordinal) &&
      rows.some((row) => cellValue(cellOn(row, day.id), measure) !== null)
        ? day
        : latest,
    null,
  );
}

/** Null when nothing counts on this day, or nothing did before it. `rows` are one treatment's. */
export function composition(
  rows: readonly MeasuredRow[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
  measure: SummaryMeasure,
): Composition | null {
  const earlier = previousMeasured(rows, observations, observation, measure);
  if (!earlier) return null;
  const stayed: NamedUnit[] = [];
  const left: AbsentUnit[] = [];
  const joined: AbsentUnit[] = [];
  const before: number[] = [];
  const now: number[] = [];
  const matchedBefore: number[] = [];
  const matchedNow: number[] = [];
  for (const row of rows) {
    const unit = { id: row.unit.id, code: row.unit.code };
    const then = cellOn(row, earlier.id);
    const cell = cellOn(row, observation.id);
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
    previousObservation: earlier.id,
    previous,
    current,
    stayed,
    left,
    joined,
    matched: from && to ? { previous: from, current: to } : null,
  };
}
