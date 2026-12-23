import { parseDate } from "@internationalized/date";

import type {
  ExperimentRecords,
  SheetCell,
  SheetRow,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import { sheetRows } from "../../domain/experiments/sheet";
import { classCount } from "../../domain/models/classes";
import type { CsvValue } from "../../lib/spreadsheet/csv";
import { spreadsheetFilename } from "../../lib/spreadsheet/workbook";
import { m } from "../../paraglide/messages";

export function experimentLongTableFilename(experiment: Experiment): string {
  return spreadsheetFilename(experiment.name, m.experiments_label(), "csv");
}

interface LongRow {
  source: ExperimentRecords;
  treatment: Treatment;
  row: SheetRow;
  baselineDay: ExperimentObservation | null;
  day: ExperimentObservation;
  cell: SheetCell;
}

type Column = readonly [name: string, value: (row: LongRow) => CsvValue];

// Names are part of the file format, so scripts written against one export read the next.
const COLUMNS: readonly Column[] = [
  ["experiment_id", ({ source }) => source.experiment.id],
  ["experiment_name", ({ source }) => source.experiment.name],
  ["archived", ({ source }) => source.experiment.archivedAt !== null],
  ["model_id", ({ source }) => source.model.id],
  ["effective_version_id", ({ source }) => source.effectiveVersionId],
  ["treatment", ({ treatment }) => treatment.name],
  ["factor_name", ({ treatment }) => treatment.factor?.name ?? null],
  ["factor_level", ({ treatment }) => treatment.factor?.level ?? null],
  ["factor_unit", ({ treatment }) => treatment.factor?.unit ?? null],
  ["unit_code", ({ row }) => row.unit.code],
  ["observation_date", ({ day }) => day.observedOn],
  [
    "days_after_inoculation",
    ({ source, day }) =>
      parseDate(day.observedOn).compare(
        parseDate(source.experiment.inoculatedOn),
      ),
  ],
  ["counted_classes", ({ day }) => day.countedClasses.join(";")],
  ["count", ({ cell }) => cell.reading?.count ?? null],
  ["baseline_count", ({ row }) => row.baseline?.count ?? null],
  ["baseline_date", ({ baselineDay }) => baselineDay?.observedOn ?? null],
  ["rate", ({ cell }) => cell.rate],
  ["reading_source", ({ cell }) => cell.reading?.source ?? null],
  ["excluded", ({ cell }) => cell.exclusion !== null],
  [
    "exclusion_reason",
    ({ cell: { exclusion } }) =>
      exclusion?.reason === "event"
        ? exclusion.event.type
        : (exclusion?.reason ?? null),
  ],
  ["unclear", ({ cell }) => cell.image?.unclear ?? false],
];

/**
 * One row per unit and observation, over the same cells as the workbook. An excluded row keeps its
 * counts beside the exclusion, and a class nobody looked for is missing rather than zero.
 */
export function experimentLongTable(source: ExperimentRecords): CsvValue[][] {
  const treatments = new Map(source.treatments.map((item) => [item.id, item]));
  const days = new Map(source.observations.map((day) => [day.id, day]));
  const columns = [
    ...COLUMNS,
    ...source.model.classes.map((name): Column => [
      `class_${name}`,
      ({ cell }) => classReading(cell, name),
    ]),
  ];
  return [
    columns.map(([name]) => name),
    ...sheetRows(source).flatMap((row) =>
      row.cells.map((cell) => {
        const long: LongRow = {
          source,
          treatment: treatments.get(row.unit.treatment)!,
          row,
          baselineDay: row.baseline
            ? days.get(row.baseline.observation)!
            : null,
          day: days.get(cell.observation)!,
          cell,
        };
        return columns.map(([, value]) => value(long));
      }),
    ),
  ];
}

function classReading(
  { reading, manual, image }: SheetCell,
  name: string,
): number | null {
  if (manual && reading?.source === "manual")
    return Object.hasOwn(manual.tally, name) ? manual.tally[name]! : null;
  if (image?.annotationTally) return classCount(image.annotationTally, name);
  return image?.detectionTally && image.detectionClasses.includes(name)
    ? classCount(image.detectionTally, name)
    : null;
}
