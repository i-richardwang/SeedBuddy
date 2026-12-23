import { denominatorGap } from "./analysis";
import { cellValue, composition } from "./composition";
import { rateKind } from "./measurement";
import type {
  CompositionChange,
  ExperimentRecords,
  ExperimentSummary,
  SheetRow,
  TreatmentDaySummary,
} from "./read-model";
import type { ExperimentObservation } from "./schema";
import { sheetRows } from "./sheet";
import { type SummaryMeasure, statistic } from "./statistic";

export function summaryCell(
  summary: ExperimentSummary,
  treatment: string,
  observation: string,
): TreatmentDaySummary | undefined {
  return summary.cells.find(
    (cell) => cell.treatment === treatment && cell.observation === observation,
  );
}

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

/** Null when the same units count as on the day compared with, or there is no such day. */
function compositionChange(
  rows: readonly SheetRow[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
  measure: SummaryMeasure,
): CompositionChange | null {
  const found = composition(rows, observations, observation, measure);
  return found && found.left.length + found.joined.length > 0
    ? {
        previousObservation: found.previousObservation,
        left: found.left.length,
        joined: found.joined.length,
      }
    : null;
}

/** One treatment on one day. `rows` are the treatment's own. */
export function treatmentDaySummary(
  treatment: string,
  rows: readonly SheetRow[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
): TreatmentDaySummary {
  const at = observations.indexOf(observation);
  const values = (measure: SummaryMeasure) =>
    rows.flatMap(({ cells }) => cellValue(cells[at]!, measure) ?? []);
  return {
    treatment,
    observation: observation.id,
    count: statistic(values("count")),
    rate: statistic(values("rate")),
    compositionChange: {
      count: compositionChange(rows, observations, observation, "count"),
      rate: compositionChange(rows, observations, observation, "rate"),
    },
  };
}

export function recordsSummary(
  records: ExperimentRecords,
  rows = sheetRows(records),
): ExperimentSummary {
  const byTreatment = new Map<string, SheetRow[]>(
    records.treatments.map(({ id }) => [id, []]),
  );
  for (const row of rows) byTreatment.get(row.unit.treatment)?.push(row);
  return {
    rateKind: rateKind(records.experiment.measurement),
    unrated: rows.flatMap(({ unit, cells }) => {
      const gap = cells.map(denominatorGap).find((gap) => gap !== null);
      return gap ? [{ id: unit.id, code: unit.code, gap }] : [];
    }),
    cells: records.treatments.flatMap(({ id }) =>
      records.observations.map((observation) =>
        treatmentDaySummary(
          id,
          byTreatment.get(id)!,
          records.observations,
          observation,
        ),
      ),
    ),
  };
}
