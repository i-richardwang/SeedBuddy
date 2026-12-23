import { type AnalysisFrame, analysisFrame, unitAnalysis } from "./analysis";
import {
  type ObservationCells,
  observationCells,
  unitDays,
} from "./cell-reading";
import { rateKind } from "./measurement";
import type {
  ExperimentRecords,
  ObservationImageCell,
  SheetCell,
  SheetRow,
  Unit,
  UnitRowOverview,
} from "./read-model";
import type { ManualReading } from "./schema";

function cellImage(
  image: ObservationImageCell,
): NonNullable<SheetCell["image"]> {
  const { unit: _unit, observation: _observation, ...evidence } = image;
  return evidence;
}

function cellManual(manual: ManualReading): NonNullable<SheetCell["manual"]> {
  const { unit: _unit, observation: _observation, ...evidence } = manual;
  return evidence;
}

function unitSheetRow(
  records: ExperimentRecords,
  unit: Unit,
  cells: ObservationCells,
  frame: AnalysisFrame,
): SheetRow {
  const days = unitDays(cells, unit.id, records.observations);
  const analysis = unitAnalysis(unit, days, frame);
  return {
    unit,
    cells: days.map((day, index): SheetCell => ({
      observation: day.observation.id,
      ...analysis.days[index]!,
      image: day.image ? cellImage(day.image) : null,
      manual: day.manual ? cellManual(day.manual) : null,
    })),
    baseline: analysis.baseline,
  };
}

export function sheetRows(records: ExperimentRecords): SheetRow[] {
  const cells = observationCells(records.images, records.manualReadings);
  const frame = analysisFrame(records.experiment, records.observations);
  return records.units.map((unit) => unitSheetRow(records, unit, cells, frame));
}

export function unitRow(
  records: ExperimentRecords,
  unitId: string,
): UnitRowOverview | null {
  const unit = records.units.find((item) => item.id === unitId);
  const treatment = records.treatments.find(
    (item) => item.id === unit?.treatment,
  );
  if (!unit || !treatment) return null;
  const [row] = sheetRows({ ...records, units: [unit] });
  return {
    experiment: records.experiment,
    treatment,
    unit,
    observations: records.observations,
    rateKind: rateKind(records.experiment.measurement),
    cells: row!.cells,
    baseline: row!.baseline,
  };
}
