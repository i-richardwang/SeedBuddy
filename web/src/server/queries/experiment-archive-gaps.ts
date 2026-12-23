import { cellReading } from "../../domain/experiments/cell-reading";
import type { ArchiveGaps } from "../../domain/experiments/read-model";
import { listManualReadings } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { experimentDesign } from "./experiment-design";
import { listImageCells } from "./experiment-records";

/** What archiving the experiment now would freeze unfinished. Null when it does not exist. */
export function experimentArchiveGaps(
  experimentId: string,
): Promise<ArchiveGaps | null> {
  return snapshot(async (db) => {
    const design = await experimentDesign(experimentId, db);
    if (!design) return null;
    const [cells, manualReadings] = await Promise.all([
      listImageCells(design.experiment, db, { units: "all" }),
      listManualReadings(experimentId, db),
    ]);
    const days = new Map(design.observations.map((day) => [day.id, day]));
    const manual = new Map(
      manualReadings.map((row) => [`${row.unit}:${row.observation}`, row]),
    );
    const gaps: ArchiveGaps = { waiting: 0, failed: 0, unread: 0 };
    for (const image of cells) {
      if (image.state === "pending") gaps.waiting++;
      else if (image.state === "failed") gaps.failed++;
      // A detection that misses a counted class gives no reading either.
      else if (
        !cellReading(
          {
            image,
            manual: manual.get(`${image.unit}:${image.observation}`) ?? null,
          },
          days.get(image.observation)!,
        )
      )
        gaps.unread++;
    }
    return gaps;
  });
}
