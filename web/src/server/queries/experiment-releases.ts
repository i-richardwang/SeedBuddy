import {
  ExperimentNotFoundError,
  ResultReleaseNotFoundError,
} from "../../domain/experiments/errors";
import type {
  ReleaseComparisonRequest,
  ResultRelease,
} from "../../domain/experiments/releases";
import { diffResults, type ResultDiff } from "../../domain/experiments/result";
import { listReleases, readExperimentRecord } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { readResult } from "./read-result";

export function experimentReleases(
  experiment: string,
): Promise<ResultRelease[]> {
  return snapshot(async (db) => {
    if (!(await readExperimentRecord(experiment, db)))
      throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
    return listReleases(experiment, db);
  });
}

/** How a release differs from another, or from what the experiment reads now. */
export function resultComparison({
  experiment,
  before,
  after,
}: ReleaseComparisonRequest): Promise<ResultDiff> {
  return snapshot(async (db) => {
    const side = async (release: string | null) => {
      const read = await readResult(
        experiment,
        release === null ? "live" : { releaseId: release },
        db,
      );
      if (!read)
        throw release === null
          ? new ExperimentNotFoundError(`Unknown experiment: ${experiment}`)
          : new ResultReleaseNotFoundError(`Unknown release: ${release}`);
      return read.result;
    };
    // In turn, so that an unknown experiment is told from an unknown release.
    const now = await side(after);
    return diffResults(await side(before), now);
  });
}
