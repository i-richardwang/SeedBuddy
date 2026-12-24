import { SEED_DETECTOR } from "../models/builtins";
import { cellReading, type ObservationCells, unitDays } from "./cell-reading";
import type { CultureEvent } from "./culture-events";
import { type Measurement, numeratorCounting } from "./measurement";
import type {
  CellReading,
  DesignObservation,
  ExperimentRecords,
  ObservationImageCell,
  SheetCell,
  SheetRow,
} from "./read-model";
import type { ExperimentObservation, ManualReading } from "./schema";

/** `records` gives each day its experiment's own numerator classes. */
export function observation(ordinal: number): DesignObservation {
  return {
    id: `day-${ordinal}`,
    ordinal,
    observedOn: `2026-09-0${ordinal}`,
    note: "",
    hasRecords: true,
    baselineDay: ordinal === 1,
    numeratorClasses: ["germinated"],
  };
}

/** Germinated seeds over the seeds of the first day, unless told otherwise. */
export function measuredDay(
  numeratorClasses = ["germinated"],
  denominatorClasses = ["ungerminated", "germinated"],
): Measurement {
  return { baselineMode: "measured_day", numeratorClasses, denominatorClasses };
}
export function fixedCount(
  defaultInitialCount: number,
  numeratorClasses = ["germinated"],
): Measurement {
  return { baselineMode: "fixed_count", numeratorClasses, defaultInitialCount };
}
export function sameDay(
  numeratorClasses = ["germinated"],
  denominatorClasses = ["ungerminated", "germinated"],
): Measurement {
  return { baselineMode: "same_day", numeratorClasses, denominatorClasses };
}
export function photograph(
  unit: string,
  day: ExperimentObservation | string,
  overrides: Partial<ObservationImageCell> = {},
): ObservationImageCell {
  const observation = typeof day === "string" ? day : day.id;
  return {
    id: `${unit}-${observation}`,
    unit,
    observation,
    digest: "a".repeat(64),
    filename: `${unit}.jpg`,
    state: "analyzed",
    detectionTally: null,
    detectionClasses: SEED_DETECTOR.classes,
    detectionVersionId: null,
    framingDigest: null,
    uncertainty: null,
    hasPendingAi: false,
    annotationTally: null,
    annotationRevisionId: null,
    error: null,
    unclear: false,
    dish: null,
    ...overrides,
  };
}
export function counted(
  unit: string,
  day: ExperimentObservation | string,
  tally: ManualReading["tally"],
): ManualReading {
  return {
    unit,
    observation: typeof day === "string" ? day : day.id,
    tally,
    recordedAt: "2026-09-08T00:00:00.000Z",
    revisionId: "5f0c7a52-9a3e-4c1e-8f0b-0a7d3c0e9b11",
    number: 1,
    recordedBy: null,
  };
}
export function event(
  type: CultureEvent["type"],
  day: ExperimentObservation,
): CultureEvent {
  return {
    id: `${type}-${day.id}`,
    type,
    observation: day.id,
    recordedAt: "2026-09-01T00:00:00.000Z",
  };
}
export function records(
  overrides: Partial<ExperimentRecords> = {},
): ExperimentRecords {
  const made: ExperimentRecords = {
    model: SEED_DETECTOR,
    defaultVersionId: null,
    effectiveVersionId: null,
    experiment: {
      id: "experiment",
      name: "Experiment",
      modelId: "seed-detector",
      pinnedVersionId: null,
      archivedAt: null,
      plantMaterial: "",
      explantType: "",
      baseMedium: "",
      notes: "",
      inoculatedOn: "2026-08-01",
      countsUnclear: false,
      measurement: measuredDay(),
      createdAt: "2026-08-01T00:00:00.000Z",
    },
    treatments: [],
    units: [],
    observations: [],
    images: [],
    manualReadings: [],
    ...overrides,
  };
  const { numeratorClasses } = made.experiment.measurement;
  return {
    ...made,
    observations: made.observations.map((day) => ({
      ...day,
      numeratorClasses,
    })),
  };
}

export function unitReading(
  cells: ObservationCells,
  unit: string,
  observation: ExperimentObservation,
  measurement: Measurement = measuredDay(),
): CellReading | null {
  const [day] = unitDays(cells, unit, [observation]);
  return cellReading(day, numeratorCounting(measurement));
}

export function rowCell(
  rows: readonly SheetRow[],
  unit: string,
  day: ExperimentObservation | string,
): SheetCell {
  const observation = typeof day === "string" ? day : day.id;
  const found = rows
    .find((row) => row.unit.id === unit)
    ?.cells.find((cell) => cell.observation === observation);
  if (!found) throw new Error(`No cell for ${unit} on ${observation}`);
  return found;
}
