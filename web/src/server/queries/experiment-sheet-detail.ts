import {
  ResultReleaseNotFoundError,
  TreatmentNotFoundError,
} from "../../domain/experiments/errors";
import { rateKind } from "../../domain/experiments/measurement";
import { unitPageOf } from "../../domain/experiments/paging";
import type {
  ExperimentDesign,
  ExperimentSheetDetail,
  UnitPage,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import type {
  ReleaseSheet,
  ReleaseSheetRequest,
} from "../../domain/experiments/releases";
import { experimentDesign, type KeptResult } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { experimentUnitPage } from "./experiment-unit-page";
import { archivedResult, keptDesign, readResult } from "./read-result";

export function experimentSheetDetail(
  experimentId: string,
  request: UnitPageRequest,
): Promise<ExperimentSheetDetail | null> {
  return snapshot(async (db) => {
    const design = await experimentDesign(experimentId, db);
    if (!design) return null;
    const kept = await archivedResult(design, db);
    return kept
      ? keptSheet(design, kept, request)
      : sheet(design, request, await experimentUnitPage(design, request, db));
  });
}

export function releaseSheetDetail({
  experiment,
  release: releaseId,
  ...request
}: ReleaseSheetRequest): Promise<ReleaseSheet> {
  return snapshot(async (db) => {
    const [design, read] = await Promise.all([
      experimentDesign(experiment, db),
      readResult(experiment, { releaseId }, db),
    ]);
    if (!design || !read?.release)
      throw new ResultReleaseNotFoundError(`Unknown release: ${releaseId}`);
    const { result, release } = read;
    return {
      ...keptSheet(design, { result, release }, request),
      release,
      summary: result.summary,
    };
  });
}

function sheet(
  design: ExperimentDesign,
  request: UnitPageRequest,
  units: UnitPage | null,
): ExperimentSheetDetail {
  if (!units)
    throw new TreatmentNotFoundError(`Unknown treatment: ${request.treatment}`);
  return {
    ...design,
    rateKind: rateKind(design.experiment.measurement),
    units,
  };
}

function keptSheet(
  live: ExperimentDesign,
  kept: KeptResult,
  request: UnitPageRequest,
): ExperimentSheetDetail {
  const design = keptDesign(live, kept);
  return sheet(
    design,
    request,
    unitPageOf(kept.result.rows, design.treatments, request),
  );
}
