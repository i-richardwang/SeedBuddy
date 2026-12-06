import type {
  ExperimentDesign,
  UnitPage,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import { sheetRows } from "../../domain/experiments/sheet";
import { countUnits } from "../experiments/public";
import type { Executor } from "../infra/db/client";
import { experimentRecords } from "./experiment-records";

export async function experimentUnitPage(
  design: ExperimentDesign,
  { treatment, query, page, pageSize }: UnitPageRequest,
  db: Executor,
): Promise<UnitPage | null> {
  if (
    treatment !== null &&
    !design.treatments.some((item) => item.id === treatment)
  ) {
    return null;
  }
  const trimmed = query?.trim() || undefined;
  const scope = treatment === null ? "all" : { treatment };
  const [total, records] = await Promise.all([
    countUnits(design.experiment.id, db, scope, trimmed),
    experimentRecords(
      design,
      db,
      scope,
      {
        offset: (page - 1) * pageSize,
        limit: pageSize,
      },
      trimmed,
    ),
  ]);
  return {
    rows: sheetRows(records),
    treatment,
    ...(trimmed ? { query: trimmed } : {}),
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
  };
}
