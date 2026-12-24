import { unitPageOf, unitPageShown } from "../../domain/experiments/paging";
import type {
  ExperimentDesign,
  ExperimentView,
  ExperimentViewRead,
  UnitPageRequest,
} from "../../domain/experiments/read-model";
import { experimentDesign, type KeptResult } from "../experiments/public";
import { type Executor, snapshot } from "../infra/db/client";
import { experimentFrame } from "./experiment-frame";
import { experimentUnitPage } from "./experiment-unit-page";
import { modelOptions, versionOptions } from "./model-options";
import {
  archivedResult,
  keptDesign,
  readResult,
  resultContext,
} from "./read-result";

export function experimentPage(experimentId: string, view: ExperimentView) {
  return snapshot(async (db) => {
    const live = await experimentDesign(experimentId, db);
    if (!live) return null;
    const kept = await archivedResult(live, db);
    const design = kept ? keptDesign(live, kept) : live;
    // Fetch frame in parallel with the view to avoid serializing the common valid-page path.
    const [frame, models, versions, shown] = await Promise.all([
      experimentFrame(design, db),
      modelOptions(db),
      versionOptions(design.experiment.modelId, db),
      readView(live, kept, view, db),
    ]);
    return "instead" in shown
      ? shown
      : { frame, models, versions, view: shown };
  });
}

async function readView(
  live: ExperimentDesign,
  kept: KeptResult | null,
  view: ExperimentView,
  db: Executor,
): Promise<ExperimentViewRead | { instead: UnitPageRequest }> {
  switch (view.tab) {
    case "units": {
      const shown = unitPageShown(
        view.units,
        kept
          ? unitPageOf(
              kept.result.rows,
              kept.result.design.treatments,
              view.units,
            )
          : await experimentUnitPage(live, view.units, db),
      );
      return "instead" in shown ? shown : { tab: "units", units: shown.page };
    }
    case "summary": {
      const read = kept ?? (await readResult(live.experiment.id, "live", db))!;
      return {
        tab: "summary",
        summary: read.result.summary,
        fingerprint: resultContext(read).fingerprint,
      };
    }
    case "treatments":
      return { tab: "treatments" };
  }
}
