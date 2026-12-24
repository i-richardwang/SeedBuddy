import {
  ResultReleaseNotFoundError,
  TreatmentNotFoundError,
} from "../../domain/experiments/errors";
import { rateKind } from "../../domain/experiments/measurement";
import { unitPageOf } from "../../domain/experiments/paging";
import type {
  ExperimentDesign,
  ExperimentSheetDetail,
  ResultDesign,
  UnitPage,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import type {
  ReleaseSheet,
  ReleaseSheetRequest,
} from "../../domain/experiments/releases";
import { experimentDesign } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { experimentUnitPage } from "./experiment-unit-page";
import { archivedResult, keptDesign, readResult } from "./read-result";

export function experimentSheetDetail(
  experimentId: string,
  request: UnitPageRequest,
): Promise<ExperimentSheetDetail | null> {
  return snapshot(async (db) => {
    const live = await experimentDesign(experimentId, db);
    if (!live) return null;
    const kept = await archivedResult(live, db);
    const design = kept ? keptDesign(live, kept) : live;
    return sheet(
      design,
      request,
      kept
        ? unitPageOf(kept.result.rows, design.treatments, request)
        : await experimentUnitPage(design, request, db),
    );
  });
}

export function releaseSheetDetail({
  experiment,
  release: releaseId,
  ...request
}: ReleaseSheetRequest): Promise<ReleaseSheet> {
  return snapshot(async (db) => {
    const read = await readResult(experiment, { releaseId }, db);
    if (!read?.release)
      throw new ResultReleaseNotFoundError(`Unknown release: ${releaseId}`);
    const { release, result } = read;
    const { design, rows, summary } = result;
    const units = unitPageOf(rows, design.treatments, request);
    return { ...sheet(design, request, units), release, summary };
  });
}

function sheet<D extends ExperimentDesign | ResultDesign>(
  design: D,
  request: UnitPageRequest,
  units: UnitPage | null,
) {
  if (!units)
    throw new TreatmentNotFoundError(`Unknown treatment: ${request.treatment}`);
  return {
    ...design,
    rateKind: rateKind(design.experiment.measurement),
    units,
  };
}
