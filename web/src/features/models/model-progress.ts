import { isReading } from "../../domain/models/comparison";
import type {
  ModelDetail,
  VersionComparison,
} from "../../domain/models/read-model";
import { getModelStamp } from "../../functions/models";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";

const SOON_MS = 5_000;
const LATER_MS = 10_000;

/** How often the open tab asks whether what it waits for has changed, or null when it waits for nothing. */
export function modelRefreshInterval(
  detail: ModelDetail<{ activeRuns: readonly unknown[] }>,
  comparison: VersionComparison | null,
): number | null {
  switch (detail.tab) {
    case "versions":
      if (comparison && isReading(comparison)) return SOON_MS;
      return detail.training.active !== null ||
        detail.versions.some(
          ({ version, comparison }) =>
            version.artifact &&
            !version.retiredAt &&
            comparison !== null &&
            isReading(comparison),
        )
        ? LATER_MS
        : null;
    case "samples": {
      const { model, samples, currentVersionId } = detail;
      if (
        model.area === "dish" &&
        samples.some((sample) => sample.dishStatus === "pending")
      )
        return SOON_MS;
      return currentVersionId !== null &&
        samples.some(
          (sample) =>
            sample.inferenceStatus === "queued" ||
            sample.inferenceStatus === "running" ||
            (sample.inferenceStatus === null &&
              sample.state !== "reviewed" &&
              sample.detectionCount === null),
        )
        ? LATER_MS
        : null;
    }
    case "review":
      return detail.activeRuns.length > 0 ? LATER_MS : null;
    case "experiments":
      return null;
  }
}

/** One probe covers every table and dialog of the open tab. */
export function useModelProgress(
  detail: ModelDetail<{ activeRuns: readonly unknown[] }>,
  comparison: VersionComparison | null,
): void {
  const interval = modelRefreshInterval(detail, comparison);
  useRefreshOnChange(
    () => getModelStamp({ data: { model: detail.model.id, tab: detail.tab } }),
    detail.stamp,
    interval ?? LATER_MS,
    interval !== null,
  );
}
