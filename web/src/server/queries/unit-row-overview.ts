import type { UnitRowOverview } from "../../domain/experiments/read-model";
import { experimentResult, unitRow } from "../../domain/experiments/result";
import type { UnitRef } from "../../domain/experiments/schema";
import { experimentDesign } from "../experiments/public";
import { snapshot } from "../infra/db/client";
import { experimentRecords } from "./experiment-records";
import { archivedResult } from "./read-result";

export function unitRowOverview(ref: UnitRef): Promise<UnitRowOverview | null> {
  return snapshot(async (db) => {
    const design = await experimentDesign(ref.experiment, db);
    if (!design) return null;
    const kept = await archivedResult(design, db);
    return unitRow(
      kept?.result ??
        experimentResult(
          await experimentRecords(design, db, { units: [ref.unit] }),
        ),
      ref.unit,
    );
  });
}
