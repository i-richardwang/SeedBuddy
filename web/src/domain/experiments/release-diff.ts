import { type Measurement, type RateKind, rateKind } from "./measurement";
import type {
  CellReading,
  Exclusion,
  ExperimentRecords,
  SheetCell,
  SheetRow,
  Statistic,
  TreatmentDaySummary,
} from "./read-model";
import type { CalendarDay, ExperimentObservation, Treatment } from "./schema";
import { sheetRows } from "./sheet";
import { recordsSummary } from "./summary";

export interface Change<T> {
  before: T;
  after: T;
}

/** What a unit read on a day, as far as a result depends on it. */
export interface CellState {
  count: number | null;
  denominator: number | null;
  rate: number | null;
  source: CellReading["source"] | null;
  exclusion: Exclusion | null;
}

export type CellChangeKind =
  | "count"
  | "source"
  | "excluded"
  | "included"
  /** Still left out, for another reason. */
  | "exclusion"
  | "denominator"
  | "photograph"
  | "treatment"
  /** Counted or reviewed again, and nothing else about the cell changed. */
  | "evidence";

export interface CellChange extends Change<CellState> {
  unit: { id: string; code: string };
  observation: { id: string; observedOn: CalendarDay };
  treatment: Change<string | null>;
  kinds: CellChangeKind[];
}

type TreatmentDayStatistics = Pick<TreatmentDaySummary, "count" | "rate">;

export interface TreatmentDayChange extends Change<TreatmentDayStatistics> {
  treatment: { id: string; name: string };
  observation: { id: string; observedOn: CalendarDay };
}

/** How one result differs from another. Null and empty fields did not change. */
export interface ResultDiff {
  /** What the rates on each side mean, whether or not that changed. */
  rateKind: Change<RateKind>;
  measurement: Change<Measurement> | null;
  countsUnclear: Change<boolean> | null;
  modelVersion: Change<string | null> | null;
  treatments: TreatmentDayChange[];
  cells: CellChange[];
}

export function isSameResult(diff: ResultDiff): boolean {
  return (
    diff.measurement === null &&
    diff.countsUnclear === null &&
    diff.modelVersion === null &&
    diff.treatments.length === 0 &&
    diff.cells.length === 0
  );
}

function changed<T>(
  before: T,
  after: T,
  same: (before: T, after: T) => boolean = Object.is,
): Change<T> | null {
  return same(before, after) ? null : { before, after };
}

function sameMeasurement(a: Measurement, b: Measurement): boolean {
  // Classes are stored in the model's order, so equal lists are written alike.
  const parts = (measurement: Measurement) => [
    measurement.baselineMode,
    measurement.numeratorClasses.join(),
    measurement.baselineMode === "fixed_count"
      ? measurement.defaultInitialCount
      : measurement.denominatorClasses.join(),
  ];
  const other = parts(b);
  return parts(a).every((part, index) => part === other[index]);
}

// The order units are summed in can shift the last bits of a mean.
const close = (a: number | null, b: number | null) =>
  a === null || b === null
    ? a === b
    : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

function sameStatistic(a: Statistic | null, b: Statistic | null): boolean {
  return a === null || b === null
    ? a === b
    : a.n === b.n && close(a.mean, b.mean) && close(a.sd, b.sd);
}

const NOTHING: CellState = {
  count: null,
  denominator: null,
  rate: null,
  source: null,
  exclusion: null,
};

function cellState(cell: SheetCell | undefined): CellState {
  return cell
    ? {
        count: cell.reading?.count ?? null,
        denominator: cell.denominator?.count ?? null,
        rate: cell.rate,
        source: cell.reading?.source ?? null,
        exclusion: cell.exclusion,
      }
    : NOTHING;
}

/** The immutable record behind the count: a manual or annotation revision. */
function evidenceOf(cell: SheetCell | undefined): string | null {
  switch (cell?.reading?.source) {
    case "manual":
      return cell.manual!.revisionId;
    case "review":
      return cell.image!.annotationRevisionId;
    default:
      return null;
  }
}

function sameExclusion(a: Exclusion, b: Exclusion): boolean {
  return a.reason === "event" && b.reason === "event"
    ? a.event.type === b.event.type &&
        a.event.observation === b.event.observation
    : a.reason === b.reason;
}

function exclusionKind(
  before: Exclusion | null,
  after: Exclusion | null,
): CellChangeKind | null {
  if (before === null) return after === null ? null : "excluded";
  if (after === null) return "included";
  return sameExclusion(before, after) ? null : "exclusion";
}

interface Side {
  records: ExperimentRecords;
  rows: ReadonlyMap<string, SheetRow>;
  treatments: ReadonlyMap<string, Treatment>;
  days: ReadonlyMap<string, ExperimentObservation>;
}

function side(records: ExperimentRecords, rows: readonly SheetRow[]): Side {
  return {
    records,
    rows: new Map(rows.map((row) => [row.unit.id, row])),
    treatments: new Map(records.treatments.map((item) => [item.id, item])),
    days: new Map(records.observations.map((day) => [day.id, day])),
  };
}

/** Both sides' entries, in the later one's order, then what only the earlier one had. */
function union<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[],
): T[] {
  const kept = new Set(after.map(({ id }) => id));
  return [...after, ...before.filter(({ id }) => !kept.has(id))];
}

function byDate(days: ExperimentObservation[]): ExperimentObservation[] {
  return days.sort((a, b) => a.observedOn.localeCompare(b.observedOn));
}

function cellChange(
  before: Side,
  after: Side,
  unit: SheetRow["unit"],
  day: ExperimentObservation,
): CellChange | null {
  const on = ({ rows }: Side) =>
    rows.get(unit.id)?.cells.find((cell) => cell.observation === day.id);
  const treatmentOf = ({ rows, treatments }: Side) => {
    const row = rows.get(unit.id);
    return row ? treatments.get(row.unit.treatment)! : null;
  };
  const from = on(before);
  const to = on(after);
  const was = cellState(from);
  const is = cellState(to);
  const kinds: CellChangeKind[] = [];
  if (was.count !== is.count) kinds.push("count");
  if (was.source !== is.source) kinds.push("source");
  const exclusion = exclusionKind(was.exclusion, is.exclusion);
  if (exclusion) kinds.push(exclusion);
  // Without a count on either side, no rate rests on the denominator.
  if (
    was.denominator !== is.denominator &&
    (was.count !== null || is.count !== null)
  )
    kinds.push("denominator");
  if ((from?.image?.digest ?? null) !== (to?.image?.digest ?? null))
    kinds.push("photograph");
  const home = treatmentOf(before);
  const moved = treatmentOf(after);
  if (
    home &&
    moved &&
    home.id !== moved.id &&
    (was.count !== null || is.count !== null)
  )
    kinds.push("treatment");
  // Any other change already says why the cell is listed.
  if (kinds.length === 0 && evidenceOf(from) !== evidenceOf(to))
    kinds.push("evidence");
  return kinds.length
    ? {
        unit: { id: unit.id, code: unit.code },
        observation: { id: day.id, observedOn: day.observedOn },
        treatment: { before: home?.name ?? null, after: moved?.name ?? null },
        kinds,
        before: was,
        after: is,
      }
    : null;
}

/** How `after` differs from `before`: two results of one experiment, or a result and its records now. */
export function releaseDiff(
  before: ExperimentRecords,
  after: ExperimentRecords,
): ResultDiff {
  const beforeRows = sheetRows(before);
  const afterRows = sheetRows(after);
  const was = side(before, beforeRows);
  const is = side(after, afterRows);
  const days = byDate(union(before.observations, after.observations));
  const units = union(before.units, after.units);
  const statistics = (
    records: ExperimentRecords,
    rows: SheetRow[],
  ): ReadonlyMap<string, TreatmentDaySummary> =>
    new Map(
      recordsSummary(records, rows).cells.map((cell) => [
        `${cell.treatment}:${cell.observation}`,
        cell,
      ]),
    );
  const beforeStatistics = statistics(before, beforeRows);
  const afterStatistics = statistics(after, afterRows);
  const statisticsOn = (
    cells: ReadonlyMap<string, TreatmentDaySummary>,
    key: string,
  ): TreatmentDayStatistics => {
    const cell = cells.get(key);
    return { count: cell?.count ?? null, rate: cell?.rate ?? null };
  };

  return {
    rateKind: {
      before: rateKind(before.experiment.measurement),
      after: rateKind(after.experiment.measurement),
    },
    measurement: changed(
      before.experiment.measurement,
      after.experiment.measurement,
      sameMeasurement,
    ),
    countsUnclear: changed(
      before.experiment.countsUnclear,
      after.experiment.countsUnclear,
    ),
    modelVersion: changed(before.effectiveVersionId, after.effectiveVersionId),
    treatments: union(before.treatments, after.treatments).flatMap(
      (treatment) =>
        days.flatMap((day): TreatmentDayChange[] => {
          const key = `${treatment.id}:${day.id}`;
          const from = statisticsOn(beforeStatistics, key);
          const to = statisticsOn(afterStatistics, key);
          return sameStatistic(from.count, to.count) &&
            sameStatistic(from.rate, to.rate)
            ? []
            : [
                {
                  treatment: { id: treatment.id, name: treatment.name },
                  observation: { id: day.id, observedOn: day.observedOn },
                  before: from,
                  after: to,
                },
              ];
        }),
    ),
    cells: units.flatMap((unit) =>
      days.flatMap((day) => cellChange(was, is, unit, day) ?? []),
    ),
  };
}
