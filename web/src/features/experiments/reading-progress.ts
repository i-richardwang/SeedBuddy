import type {
  ExperimentFrame,
  ExperimentProgress,
} from "../../domain/experiments/read-model";
import { getExperimentProgress } from "../../functions/experiments";
import { useRefreshOnChange } from "../../ui/hooks/useRefreshOnChange";

const WAITING_REFRESH_MS = 5000;

function progressKey({
  photographs,
  waitingDigest,
}: ExperimentProgress): string {
  return `${photographs}:${waitingDigest}`;
}

export function useReadingProgress(frame: ExperimentFrame): void {
  useRefreshOnChange(
    async () => {
      const progress = await getExperimentProgress({
        data: { experiment: frame.experiment.id },
      });
      return progress ? progressKey(progress) : null;
    },
    progressKey(frame.progress),
    WAITING_REFRESH_MS,
    frame.experiment.archivedAt === null && frame.progress.waiting > 0,
  );
}
