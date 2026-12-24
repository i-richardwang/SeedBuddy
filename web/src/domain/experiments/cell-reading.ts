import { countClasses, sameClasses, type Tally } from "../models/classes";
import type { Counting } from "./measurement";
import type {
  CellReading,
  DesignObservation,
  ObservationImageCell,
  ReviewState,
} from "./read-model";
import type { ExperimentObservation, ManualReading } from "./schema";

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
  { answers }: Pick<Counting, "answers">,
): string[] {
  if (!image?.detectionTally || image.annotationTally) return [];
  return answers.filter((name) => !image.detectionClasses.includes(name));
}

export function cellReadingFromImage(
  image: PhotographEvidence | null | undefined,
  counting: Counting,
): CellReading | null {
  if (!image) return null;
  const tally = image.annotationTally ?? image.detectionTally;
  if (!tally || unfoundClasses(image, counting).length) return null;
  return {
    count: countClasses(tally, counting.classes),
    source: image.annotationTally ? "review" : "detection",
  };
}

/** A class missing from a manual tally was not answered, which is not the same as zero. */
export function unansweredClasses(
  tally: Tally,
  answers: readonly string[],
): string[] {
  return answers.filter((name) => !Object.hasOwn(tally, name));
}

function manualReading(
  manual: Pick<ManualReading, "tally"> | null,
  { classes, answers }: Counting,
): CellReading | null {
  if (!manual || unansweredClasses(manual.tally, answers).length) return null;
  return { count: countClasses(manual.tally, classes), source: "manual" };
}

export function cellReading(
  cell: DayEvidence | null | undefined,
  counting: Counting,
): CellReading | null {
  if (!cell) return null;
  return (
    manualReading(cell.manual, counting) ??
    cellReadingFromImage(cell.image, counting)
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

export interface CountedDay {
  observation: Pick<DesignObservation, "numeratorClasses">;
  reading: CellReading | null;
}

/** Two counts can be told apart by a difference only when both are of the same classes. */
export function countsAlike(
  a: CountedDay["observation"],
  b: CountedDay["observation"],
): boolean {
  return sameClasses(a.numeratorClasses, b.numeratorClasses);
}

/**
 * How the count moved from one day to another, whether or not either is excluded. Null between days
 * that count different classes, which only results kept from before one measurement have.
 */
export function countChange(from: CountedDay, to: CountedDay): number | null {
  return from.reading &&
    to.reading &&
    countsAlike(from.observation, to.observation)
    ? to.reading.count - from.reading.count
    : null;
}
