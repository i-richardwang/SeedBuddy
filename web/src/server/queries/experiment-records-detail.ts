import type { ExperimentRecords } from "../../domain/experiments/read-model";
import { type Executor, inSnapshot } from "../infra/db/client";
import { experimentDesign } from "./experiment-design";
import { experimentRecords } from "./experiment-records";

export function experimentRecordsDetail(
  experimentId: string,
  db?: Executor,
): Promise<ExperimentRecords | null> {
  return inSnapshot(db, async (db) => {
    const design = await experimentDesign(experimentId, db);
    return design ? experimentRecords(design, db) : null;
  });
}
