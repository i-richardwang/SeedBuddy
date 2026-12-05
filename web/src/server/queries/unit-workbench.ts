import type { Experiment, UnitRef } from "../../domain/experiments/schema";
import { imageSteps } from "../../domain/images/steps";
import { listModelTags } from "../corpus/public";
import { type Executor, snapshot } from "../infra/db/client";
import { pendingExperimentPhotos } from "./experiment-frame";
import { type UnitView, unitDetail } from "./unit-detail";

export function unitWorkbench(
  ref: UnitRef,
  view: UnitView & { queue?: "pending" },
) {
  return snapshot(async (db) => {
    const series = await unitDetail(ref, view, db);
    if (!series || "instead" in series) return series;
    const tags =
      series.experiment.archivedAt === null && series.shown
        ? await listModelTags(series.shown.model.id, db)
        : [];
    const digest = series.shown?.review.ref.digest;
    const pendingQueue =
      series.experiment.archivedAt === null && view.queue && digest
        ? await experimentQueueSteps(series.experiment, digest, db)
        : null;
    return { ...series, tags, pendingQueue };
  });
}

async function experimentQueueSteps(
  experiment: Experiment,
  digest: string,
  db: Executor,
) {
  const photos = await pendingExperimentPhotos(experiment, db, digest);
  const steps = imageSteps(
    photos.map((photo) => ({ digest: photo.digest, pending: true })),
    digest,
  );
  if (!steps) return null;
  const target = (digest?: string) => {
    const photo = photos.find((row) => row.digest === digest);
    return photo ? { unit: photo.unit, observation: photo.observation } : null;
  };
  return {
    previous: target(steps.previous),
    next: target(steps.next),
    nextPending: target(steps.nextPending),
    position: steps.position,
  };
}
