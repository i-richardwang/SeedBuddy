import { and, asc, eq, notExists } from "drizzle-orm";

import type { ImageRef } from "../../domain/images/schema";
import type { UnclearCleared } from "../../domain/images/unclear";
import { clearImageUnclear } from "../images/public";
import {
  type Executor,
  inTransaction,
  operationTime,
} from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  images,
  modelSampleRemovals,
  modelSamples,
} from "../infra/db/schema";
import { lockCorpus } from "../models/public";
import { hasConfirmedAnnotation } from "../readings/public";
import { eligibleExperimentPhotos, insertLockedSamples } from "./samples";

/**
 * The photographs a model's samples still miss: confirmed, counted by an experiment that syncs, and
 * never removed from the samples by hand.
 */
function missingPhotos(model: string, db: Executor) {
  const { imageId } = experimentObservationImages;
  return eligibleExperimentPhotos(
    db,
    and(
      eq(experiments.modelId, model),
      experiments.syncSamples,
      hasConfirmedAnnotation(imageId, experiments.modelId),
      ...[modelSamples, modelSampleRemovals].map((table) =>
        notExists(
          db
            .select({ id: table.imageId })
            .from(table)
            .where(and(eq(table.modelId, model), eq(table.imageId, imageId))),
        ),
      ),
    ),
  );
}

/**
 * Brings a model's samples up to date with the experiments that sync to it, and returns how many
 * joined. It only ever adds: a photograph marked unclear or excluded later stays where it is.
 *
 * Takes the model lock, so a caller already holding an image lock would deadlock with
 * `addModelSamples`.
 */
export function syncSubscribedSamples(
  model: string,
  db?: Executor,
): Promise<number> {
  return inTransaction(db, async (db) => {
    // Most changes bring nothing, and those leave the model unlocked.
    const [missing] = await missingPhotos(model, db).limit(1);
    if (!missing) return 0;
    await lockCorpus(model, db);
    const photos = await missingPhotos(model, db)
      .orderBy(asc(experimentObservationImages.imageId))
      // Until they are samples, nothing else keeps these images from being collected.
      .for("key share", { of: images });
    const { added } = await insertLockedSamples(
      model,
      [...new Map(photos.map((photo) => [photo.digest, photo])).values()],
      [],
      await operationTime(db),
      db,
    );
    return added;
  });
}

/**
 * Follows a review that has already been saved. The review stands whatever happens here, and every
 * training run syncs again before it freezes its samples, so a failure is only reported.
 */
export async function syncReviewedSamples(model: string): Promise<void> {
  try {
    await syncSubscribedSamples(model);
  } catch (error) {
    console.error(
      "Reviewed photographs did not join the samples; the next sync adds them",
      { model },
      error,
    );
  }
}

/** Clears the mark and lets the photograph join the samples it was kept out of. */
export function clearUnclearMark(
  ref: ImageRef,
  db?: Executor,
): Promise<UnclearCleared> {
  return inTransaction(db, async (db) => {
    const subscribed = await db
      .selectDistinct({ model: experiments.modelId })
      .from(experimentObservationImages)
      .innerJoin(
        experiments,
        eq(experiments.id, experimentObservationImages.experimentId),
      )
      .where(
        and(
          eq(experimentObservationImages.imageId, ref.digest),
          experiments.syncSamples,
        ),
      )
      .orderBy(experiments.modelId);
    // Models before the image, in the order every other writer of samples takes them.
    for (const { model } of subscribed) await lockCorpus(model, db);
    const outcome = await clearImageUnclear(ref, db);
    if (outcome.cleared)
      for (const { model } of subscribed)
        await syncSubscribedSamples(model, db);
    return outcome;
  });
}
