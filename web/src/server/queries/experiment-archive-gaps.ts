import { firstObservation } from "../../domain/experiments/analysis";
import { cellReading } from "../../domain/experiments/cell-reading";
import { dayCountings } from "../../domain/experiments/measurement";
import type { ArchiveGaps } from "../../domain/experiments/read-model";
import { listManualReadings, listUnits } from "../experiments/public";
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
    const [cells, manualReadings, units] = await Promise.all([
      listImageCells(design.experiment, db, { units: "all" }),
      listManualReadings(experimentId, db),
      listUnits(experimentId, db),
    ]);
    const { measurement } = design.experiment;
    const first = firstObservation(design.observations)?.id;
    const baselines = new Map(
      units.map((unit) => [unit.id, unit.baseline ?? first]),
    );
    const manual = new Map(
      manualReadings.map((row) => [`${row.unit}:${row.observation}`, row]),
    );
    const gaps: ArchiveGaps = { waiting: 0, failed: 0, unread: 0 };
    for (const image of cells) {
      if (image.state === "pending") gaps.waiting++;
      else if (image.state === "failed") gaps.failed++;
      // A detection that cannot find a class the measurement needs gives no reading either.
      else {
        const cell = {
          image,
          manual: manual.get(`${image.unit}:${image.observation}`) ?? null,
        };
        const baselineDay = baselines.get(image.unit) === image.observation;
        if (
          dayCountings(measurement, { baselineDay }).some(
            (counting) => !cellReading(cell, counting),
          )
        )
          gaps.unread++;
      }
    }
    return gaps;
  });
}
