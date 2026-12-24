import type { ArchiveGaps } from "../../domain/experiments/read-model";
import { readResult } from "./read-result";

/** What keeping the experiment's result now would leave unfinished. Null when it does not exist. */
export async function experimentArchiveGaps(
  experimentId: string,
): Promise<ArchiveGaps | null> {
  const read = await readResult(experimentId, "live");
  if (!read) return null;
  const gaps: ArchiveGaps = { waiting: 0, failed: 0, unread: 0 };
  for (const { cells, baseline } of read.result.rows)
    for (const { image, observation, reading, denominator } of cells) {
      if (!image) continue;
      if (image.state === "pending") gaps.waiting++;
      else if (image.state === "failed") gaps.failed++;
      // A detection that cannot find a class the measurement needs gives no reading either.
      else if (
        !reading ||
        // The day's own denominator: a shared one is read on the unit's baseline day, a proportion's
        // on every day.
        (baseline
          ? baseline.observation === observation && baseline.gap === "unread"
          : denominator?.gap === "unread")
      )
        gaps.unread++;
    }
  return gaps;
}
