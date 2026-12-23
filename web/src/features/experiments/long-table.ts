import { parseDate } from "@internationalized/date";

import { rateKind } from "../../domain/experiments/measurement";
import type {
  ExperimentRecords,
  SheetCell,
  SheetRow,
} from "../../domain/experiments/read-model";
import type { ReleaseStamp } from "../../domain/experiments/releases";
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
import { releaseFileSuffix } from "./labels";

export function experimentLongTableFilename(
  experiment: Experiment,
  release: ReleaseStamp | null = null,
): string {
  return spreadsheetFilename(
    experiment.name,
    m.experiments_label(),
    "csv",
    releaseFileSuffix(release),
  );
}

interface LongRow {
  source: ExperimentRecords;
  /** Null for an experiment exported as it reads now. */
  release: ReleaseStamp | null;
  treatment: Treatment;
  row: SheetRow;
  /** The day the row's denominator was counted on. */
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
  ["release_version", ({ release }) => release?.version ?? null],
  ["release_label", ({ release }) => release?.label ?? null],
  ["released_at", ({ release }) => release?.createdAt ?? null],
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
  ["baseline_mode", ({ source }) => source.experiment.measurement.baselineMode],
  ["rate_kind", ({ source }) => rateKind(source.experiment.measurement)],
  [
    "numerator_classes",
    ({ source }) => source.experiment.measurement.numeratorClasses.join(";"),
  ],
  [
    "denominator_classes",
    ({
      source: {
        experiment: { measurement },
      },
    }) =>
      measurement.baselineMode === "fixed_count"
        ? null
        : measurement.denominatorClasses.join(";"),
  ],
  ["numerator_count", ({ cell }) => cell.reading?.count ?? null],
  ["denominator_count", ({ cell }) => cell.denominator?.count ?? null],
  ["baseline_date", ({ baselineDay }) => baselineDay?.observedOn ?? null],
  ["rate", ({ cell }) => cell.rate],
  ["denominator_source", ({ cell }) => cell.denominator?.source ?? null],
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
 * One row per unit and observation, over the same cells as the workbook. A rate is always the
 * row's own numerator_count over its denominator_count, and rate_kind says what it means. An
 * excluded row keeps its counts beside the exclusion, and a class nobody looked for is missing
 * rather than zero.
 */
export function experimentLongTable(
  source: ExperimentRecords,
  release: ReleaseStamp | null = null,
): CsvValue[][] {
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
        const baselineDay = cell.denominator?.observation;
        const long: LongRow = {
          source,
          release,
          treatment: treatments.get(row.unit.treatment)!,
          row,
          baselineDay: baselineDay ? days.get(baselineDay)! : null,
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
