import { denominatorGap } from "./analysis";
import { cellValue, compositionChanges } from "./composition";
import { rateKind } from "./measurement";
import type {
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

/** One treatment on every day. `rows` are the treatment's own. */
function treatmentSummary(
  treatment: string,
  rows: readonly SheetRow[],
  observations: readonly ExperimentObservation[],
): TreatmentDaySummary[] {
  const change = {
    count: compositionChanges(rows, observations, "count"),
    rate: compositionChanges(rows, observations, "rate"),
  };
  return observations.map((observation, at) => {
    const values = (measure: SummaryMeasure) =>
      rows.flatMap(({ cells }) => cellValue(cells[at]!, measure) ?? []);
    return {
      treatment,
      observation: observation.id,
      count: statistic(values("count")),
      rate: statistic(values("rate")),
      compositionChange: {
        count: change.count[at] ?? null,
        rate: change.rate[at] ?? null,
      },
    };
  });
}

/** One treatment on one day. `rows` are the treatment's own. */
export function treatmentDaySummary(
  treatment: string,
  rows: readonly SheetRow[],
  observations: readonly ExperimentObservation[],
  observation: ExperimentObservation,
): TreatmentDaySummary {
  return treatmentSummary(treatment, rows, observations)[
    observations.indexOf(observation)
  ]!;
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
      treatmentSummary(id, byTreatment.get(id)!, records.observations),
    ),
  };
}
