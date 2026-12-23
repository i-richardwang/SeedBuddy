import {
  ExperimentNotFoundError,
  ResultReleaseNotFoundError,
  TreatmentNotFoundError,
} from "../../domain/experiments/errors";
import { rateKind } from "../../domain/experiments/measurement";
import {
  type ResultDiff,
  releaseDiff,
} from "../../domain/experiments/release-diff";
import type {
  ReleaseComparisonRequest,
  ReleaseRef,
  ReleaseSheet,
  ReleaseSheetRequest,
  ResultRelease,
} from "../../domain/experiments/releases";
import { sheetRows } from "../../domain/experiments/sheet";
import { recordsSummary } from "../../domain/experiments/summary";
import {
  type FrozenResult,
  listReleases,
  readExperimentRecord,
  readFrozenResult,
} from "../experiments/public";
import { type Executor, snapshot } from "../infra/db/client";
import { experimentRecordsDetail } from "./experiment-records-detail";

export function experimentReleases(
  experiment: string,
): Promise<ResultRelease[]> {
  return snapshot(async (db) => {
    if (!(await readExperimentRecord(experiment, db)))
      throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
    return listReleases(experiment, db);
  });
}

/** Null when the experiment has no such release. */
export function frozenResult(ref: ReleaseRef): Promise<FrozenResult | null> {
  return snapshot((db) => readFrozenResult(ref, db));
}

async function requireFrozenResult(
  ref: ReleaseRef,
  db: Executor,
): Promise<FrozenResult> {
  const result = await readFrozenResult(ref, db);
  if (!result)
    throw new ResultReleaseNotFoundError(`Unknown release: ${ref.release}`);
  return result;
}

export function releaseSheetDetail({
  treatment,
  page,
  pageSize,
  ...ref
}: ReleaseSheetRequest): Promise<ReleaseSheet> {
  return snapshot(async (db) => {
    const { release, records } = await requireFrozenResult(ref, db);
    const {
      units: _,
      images: _images,
      manualReadings: _manual,
      ...design
    } = records;
    if (
      treatment !== null &&
      !design.treatments.some((item) => item.id === treatment)
    )
      throw new TreatmentNotFoundError(`Unknown treatment: ${treatment}`);
    const rows = sheetRows(records);
    const chosen = rows.filter(
      ({ unit }) => treatment === null || unit.treatment === treatment,
    );
    const offset = (page - 1) * pageSize;
    return {
      ...design,
      release,
      rateKind: rateKind(design.experiment.measurement),
      summary: recordsSummary(records, rows),
      units: {
        rows: chosen.slice(offset, offset + pageSize),
        treatment,
        total: chosen.length,
        page,
        pageSize,
        pages: Math.max(1, Math.ceil(chosen.length / pageSize)),
      },
    };
  });
}

/** How a release differs from another, or from what the experiment reads now. */
export function releaseComparison({
  experiment,
  before,
  after,
}: ReleaseComparisonRequest): Promise<ResultDiff> {
  return snapshot(async (db) => {
    const { records } = await requireFrozenResult(
      { experiment, release: before },
      db,
    );
    const later =
      after === null
        ? (await experimentRecordsDetail(experiment, db))!
        : (await requireFrozenResult({ experiment, release: after }, db))
            .records;
    return releaseDiff(records, later);
  });
}
