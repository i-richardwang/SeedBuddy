import type { ReleaseStamp } from "../../domain/experiments/releases";
import {
  type ExperimentResult,
  resultTable,
} from "../../domain/experiments/result";
import type { Experiment } from "../../domain/experiments/schema";
import type { CsvValue } from "../../lib/spreadsheet/csv";
import { spreadsheetFilename } from "../../lib/spreadsheet/workbook";
import { m } from "../../paraglide/messages";
import { releaseFileSuffix } from "./labels";

export function experimentLongTableFilename(
  experiment: Pick<Experiment, "name">,
  release: ReleaseStamp | null,
): string {
  return spreadsheetFilename(
    experiment.name,
    m.experiments_label(),
    "csv",
    releaseFileSuffix(release),
  );
}

/** The result's own table, each row ending in where the export came from. */
export function experimentLongTable(
  result: ExperimentResult,
  release: ReleaseStamp | null,
): CsvValue[][] {
  const { columns, rows } = resultTable(result);
  const stamp = {
    archived: result.design.experiment.archivedAt !== null,
    release_version: release?.version ?? null,
    release_label: release?.label ?? null,
    released_at: release?.createdAt ?? null,
  };
  return [
    [...columns, ...Object.keys(stamp)],
    ...rows.map((row) => [...row, ...Object.values(stamp)]),
  ];
}
