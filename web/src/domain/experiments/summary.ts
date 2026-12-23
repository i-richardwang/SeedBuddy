import { sameClasses } from "../models/classes";
import { firstObservation } from "./analysis";
import type {
  ExperimentRecords,
  ExperimentSummary,
  Statistic,
  TreatmentDaySummary,
} from "./read-model";
import type { ExperimentObservation } from "./schema";
import { sheetRows } from "./sheet";

export function summaryCell(
  summary: ExperimentSummary,
  treatment: string,
  observation: string,
): TreatmentDaySummary | undefined {
  return summary.cells.find(
    (cell) => cell.treatment === treatment && cell.observation === observation,
  );
}

export type SummaryMeasure = "count" | "rate";

export function summaryMeasure(
  summary: ExperimentSummary,
  observation: string,
): SummaryMeasure {
  return summary.cells.some(
    (cell) => cell.observation === observation && cell.rate !== null,
  )
    ? "rate"
    : "count";
}

/** The observations that count other classes than the one before them, so their numbers start a new series. */
export function countingChanges(
  observations: readonly ExperimentObservation[],
): ExperimentObservation[] {
  return observations.filter((observation, index) => {
    const previous = observations[index - 1];
    return (
      previous !== undefined &&
      !sameClasses(previous.countedClasses, observation.countedClasses)
    );
  });
}

export function statistic(values: readonly number[]): Statistic | null {
  const n = values.length;
  if (n === 0) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  if (n === 1) return { n, mean, sd: null, se: null };
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  const sd = Math.sqrt(squares / (n - 1));
  return { n, mean, sd, se: sd / Math.sqrt(n) };
}

function summaryKey(treatment: string, observation: string): string {
  return `${treatment}:${observation}`;
}

export function recordsSummary(
  records: ExperimentRecords,
  rows = sheetRows(records),
): ExperimentSummary {
  const numbers = new Map<string, { count: number; rate: number | null }[]>();
  const unrated: ExperimentSummary["unrated"] = [];
  for (const { unit, cells, baseline } of rows) {
    if (baseline?.wanted && baseline.gap)
      unrated.push({ id: unit.id, code: unit.code, gap: baseline.gap });
    for (const cell of cells) {
      if (cell.exclusion || !cell.reading) continue;
      const key = summaryKey(unit.treatment, cell.observation);
      const entry = numbers.get(key) ?? [];
      entry.push({ count: cell.reading.count, rate: cell.rate });
      numbers.set(key, entry);
    }
  }

  return {
    first: firstObservation(records.observations)?.id ?? null,
    unrated,
    cells: records.treatments.flatMap((treatment) =>
      records.observations.map((observation): TreatmentDaySummary => {
        const units =
          numbers.get(summaryKey(treatment.id, observation.id)) ?? [];
        return {
          treatment: treatment.id,
          observation: observation.id,
          count: statistic(units.map((unit) => unit.count)),
          rate: statistic(
            units.flatMap((unit) => (unit.rate === null ? [] : [unit.rate])),
          ),
        };
      }),
    ),
  };
}
