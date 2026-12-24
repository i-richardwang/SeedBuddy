import type { ExperimentSummary } from "../../domain/experiments/read-model";
import type { ReleaseRef } from "../../domain/experiments/releases";
import type { ResultOverview } from "../../domain/experiments/result";
import { readResult, resultContext } from "./read-result";

export async function experimentSummaryDetail(
  experimentId: string,
): Promise<ExperimentSummary | null> {
  const read = await readResult(experimentId, "live");
  return read?.result.summary ?? null;
}

/** A release's statistics, with the design to show them by. */
export async function releaseSummaryDetail({
  experiment,
  release,
}: ReleaseRef): Promise<ResultOverview | null> {
  const read = await readResult(experiment, { releaseId: release });
  if (!read) return null;
  const { design, summary } = read.result;
  return { ...resultContext(read), design, summary };
}
