import type { ExperimentRecords } from "../../domain/experiments/read-model";
import { listManualReadings, listUnits } from "../experiments/public";
import type { Executor } from "../infra/db/client";
import { experimentDesign } from "./experiment-design";
import { listImageCells } from "./experiment-records";

/**
 * What a release freezes. Unlike other reads of a whole experiment it takes every detection's box
 * scores along, since a later detection can replace them.
 */
export async function releaseRecords(
  experimentId: string,
  db: Executor,
): Promise<ExperimentRecords | null> {
  const design = await experimentDesign(experimentId, db);
  if (!design) return null;
  const everything = { units: "all" } as const;
  const [units, images, manualReadings] = await Promise.all([
    listUnits(experimentId, db),
    listImageCells(design.experiment, db, everything, true),
    listManualReadings(experimentId, db, everything),
  ]);
  return { ...design, units, images, manualReadings };
}
