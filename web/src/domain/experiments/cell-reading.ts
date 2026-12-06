import { chosenClasses, countClasses, sameClasses } from "../models/classes";
import type { Model } from "../models/schema";
import type {
  CellReading,
  ObservationImageCell,
  ReviewState,
} from "./read-model";
import type { ExperimentObservation, ManualReading } from "./schema";

export function resolveCountedClasses(
  model: Pick<Model, "classes" | "countedClasses">,
  requested: readonly string[] | undefined,
): string[] {
  return requested
    ? chosenClasses(model.classes, requested)
    : [...model.countedClasses];
}

function cellKey(unit: string, observation: string): string {
  return `${unit}:${observation}`;
}

type PhotographEvidence = Pick<
  ObservationImageCell,
  "annotationTally" | "detectionTally" | "detectionClasses" | "unclear"
>;

export interface DayEvidence {
  image: PhotographEvidence | null;
  manual: Pick<ManualReading, "tally"> | null;
}

export interface EvidenceDay extends DayEvidence {
  observation: ExperimentObservation;
}

export interface UnitCell {
  image: ObservationImageCell | null;
  manual: ManualReading | null;
}

const EMPTY_CELL: UnitCell = { image: null, manual: null };

export type ObservationCells = ReadonlyMap<string, UnitCell>;

export function observationCells(
  images: readonly ObservationImageCell[],
  manualReadings: readonly ManualReading[],
): ObservationCells {
  const cells = new Map<string, UnitCell>();
  for (const image of images) {
    cells.set(cellKey(image.unit, image.observation), { image, manual: null });
  }
  for (const manual of manualReadings) {
    const key = cellKey(manual.unit, manual.observation);
    cells.set(key, { image: cells.get(key)?.image ?? null, manual });
  }
  return cells;
}

export function imageReview(image: ObservationImageCell): ReviewState {
  return image.annotationTally ? "reviewed" : "unreviewed";
}

export function unfoundClasses(
  image: PhotographEvidence | null | undefined,
  observation: Pick<ExperimentObservation, "countedClasses">,
): string[] {
  if (!image?.detectionTally || image.annotationTally) return [];
  return observation.countedClasses.filter(
    (name) => !image.detectionClasses.includes(name),
  );
}

export function cellReadingFromImage(
  image: PhotographEvidence | null | undefined,
  observation: Pick<ExperimentObservation, "countedClasses">,
): CellReading | null {
  if (!image) return null;
  const tally = image.annotationTally ?? image.detectionTally;
  if (!tally || unfoundClasses(image, observation).length) return null;
  return {
    count: countClasses(tally, observation.countedClasses),
    source: image.annotationTally ? "review" : "detection",
  };
}

// Missing keys in a manual tally mean unanswered (not zero), so all countedClasses must be present.
function manualReading(
  manual: Pick<ManualReading, "tally"> | null,
  observation: Pick<ExperimentObservation, "countedClasses">,
): CellReading | null {
  if (!manual) return null;
  const answered = observation.countedClasses.every((name) =>
    Object.hasOwn(manual.tally, name),
  );
  return answered
    ? {
        count: countClasses(manual.tally, observation.countedClasses),
        source: "manual",
      }
    : null;
}

export function cellReading(
  cell: DayEvidence | null | undefined,
  observation: Pick<ExperimentObservation, "countedClasses">,
): CellReading | null {
  if (!cell) return null;
  return (
    manualReading(cell.manual, observation) ??
    cellReadingFromImage(cell.image, observation)
  );
}

export interface UnitDay extends UnitCell {
  observation: ExperimentObservation;
}

export function unitDays(
  cells: ObservationCells,
  unit: string,
  observations: readonly ExperimentObservation[],
): UnitDay[] {
  return observations.map((observation) => ({
    observation,
    ...(cells.get(cellKey(unit, observation.id)) ?? EMPTY_CELL),
  }));
}

export function countChange(from: UnitDay, to: UnitDay): number | null {
  const alike = sameClasses(
    from.observation.countedClasses,
    to.observation.countedClasses,
  );
  if (!alike) return null;
  const before = cellReading(from, from.observation);
  const after = cellReading(to, to.observation);
  return before && after ? after.count - before.count : null;
}
