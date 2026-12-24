import { denominatorGap } from "./analysis";
import { cellValue, compositionChanges } from "./composition";
import { rateKind } from "./measurement";
import type {
  ExperimentDesign,
  ExperimentSummary,
  SheetRow,
  TreatmentDaySummary,
} from "./read-model";
import type { ExperimentObservation } from "./schema";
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

/** `rows` are the design's units, each with one cell per observation in the same places. */
export function resultSummary(
  {
    experiment,
    treatments,
    observations,
  }: Pick<ExperimentDesign, "experiment" | "treatments" | "observations">,
  rows: readonly SheetRow[],
): ExperimentSummary {
  const byTreatment = new Map<string, SheetRow[]>(
    treatments.map(({ id }) => [id, []]),
  );
  for (const row of rows) byTreatment.get(row.unit.treatment)?.push(row);
  return {
    rateKind: rateKind(experiment.measurement),
    unrated: rows.flatMap(({ unit, cells }) => {
      const gap = cells.map(denominatorGap).find((gap) => gap !== null);
      return gap ? [{ id: unit.id, code: unit.code, gap }] : [];
    }),
    cells: treatments.flatMap(({ id }) =>
      treatmentSummary(id, byTreatment.get(id)!, observations),
    ),
  };
}
