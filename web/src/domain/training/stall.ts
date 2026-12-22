import type { TrainingRun } from "./schema";

export const TRAINING_STALL_MINUTES = 15;

export type TrainingRunStall = "worker-lost" | "no-progress";

/** `held` says whether the run still occupies its worker's live session. */
export function trainingRunStall(
  run: Pick<TrainingRun, "state" | "lastProgressAt">,
  { at, held }: { at: Date; held: boolean },
): TrainingRunStall | null {
  if (run.state.status !== "running") return null;
  if (!held) return "worker-lost";
  if (
    run.lastProgressAt !== null &&
    at.getTime() - Date.parse(run.lastProgressAt) >
      TRAINING_STALL_MINUTES * 60_000
  )
    return "no-progress";
  return null;
}
