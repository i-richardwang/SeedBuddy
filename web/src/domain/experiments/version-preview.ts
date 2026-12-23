import type { Tally } from "../models/classes";
import { cellValue } from "./composition";
import { type RateKind, rateKind } from "./measurement";
import type { ExperimentRecords, SheetRow } from "./read-model";
import { sheetRows } from "./sheet";
import type { SummaryMeasure } from "./statistic";
import { recordsSummary } from "./summary";

/** What one version counted on photographs, by observation image. */
export interface VersionReadings {
  classes: string[];
  tallies: ReadonlyMap<string, Tally>;
}

/** What reading an experiment with another version would change in its results. */
export interface VersionPreview {
  rateKind: RateKind;
  /** Only cells that count. `lost` ones need a class the version does not find. */
  cells: { changed: number; lost: number; gained: number };
  /** The furthest any treatment's mean moves on one day. Null when no mean stands on both sides. */
  meanShift: Record<SummaryMeasure, number | null>;
}

/** Confirmed photographs keep their annotation, and those the version has not read keep their reading. */
function readBy(
  records: ExperimentRecords,
  { classes, tallies }: VersionReadings,
): ExperimentRecords {
  return {
    ...records,
    images: records.images.map((image) => {
      const tally = tallies.get(image.id);
      return tally
        ? { ...image, detectionTally: tally, detectionClasses: classes }
        : image;
    }),
  };
}

function changedCells(
  before: readonly SheetRow[],
  after: readonly SheetRow[],
): VersionPreview["cells"] {
  const cells = { changed: 0, lost: 0, gained: 0 };
  for (const [row, { cells: days }] of before.entries())
    for (const [day, cell] of days.entries()) {
      const was = cellValue(cell, "count");
      const is = cellValue(after[row]!.cells[day]!, "count");
      if (was === is) continue;
      if (is === null) cells.lost++;
      else if (was === null) cells.gained++;
      else cells.changed++;
    }
  return cells;
}

export function versionPreview(
  before: ExperimentRecords,
  readings: VersionReadings,
): VersionPreview {
  const after = readBy(before, readings);
  const [beforeRows, afterRows] = [sheetRows(before), sheetRows(after)];
  const [was, is] = [
    recordsSummary(before, beforeRows).cells,
    recordsSummary(after, afterRows).cells,
  ];
  const furthest = (measure: SummaryMeasure) =>
    was.reduce<number | null>((furthest, cell, at) => {
      const from = cell[measure];
      const to = is[at]![measure];
      return from && to
        ? Math.max(furthest ?? 0, Math.abs(to.mean - from.mean))
        : furthest;
    }, null);
  return {
    rateKind: rateKind(before.experiment.measurement),
    cells: changedCells(beforeRows, afterRows),
    meanShift: { count: furthest("count"), rate: furthest("rate") },
  };
}
