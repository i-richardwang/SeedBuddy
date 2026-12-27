import {
  and,
  asc,
  eq,
  exists,
  notExists,
  or,
  type SQLWrapper,
  sql,
} from "drizzle-orm";

import { SampleModelMismatchError } from "../../domain/corpus/errors";
import type {
  SampleSource,
  SampleSourceState,
} from "../../domain/corpus/schema";
import { ExperimentNotFoundError } from "../../domain/experiments/errors";
import { createDrain } from "../../lib/async/work";
import { followCorpusSync } from "../infra/corpus-sync";
import {
  database,
  type Executor,
  inTransaction,
  operationTime,
  transaction,
} from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  images,
  modelSampleRemovals,
  modelSampleSources,
  modelSamples,
  models,
} from "../infra/db/schema";
import { lockCorpus } from "../models/public";
import { hasConfirmedAnnotation } from "../readings/public";
import {
  eligibleExperimentPhotos,
  eligiblePhotoOrder,
  insertLockedSamples,
} from "./samples";
import { convergeDishSplits, straySamples } from "./splits";

/**
 * The photographs a model's samples still miss: confirmed, counted by one of its sources, and never
 * removed from the samples by hand.
 */
function missingPhotos(model: SQLWrapper | string, db: Executor) {
  const { imageId } = experimentObservationImages;
  const held = (table: typeof modelSamples | typeof modelSampleRemovals) =>
    db
      .select({ id: table.imageId })
      .from(table)
      .where(and(eq(table.modelId, model), eq(table.imageId, imageId)));
  return eligibleExperimentPhotos(
    db,
    and(
      exists(
        db
          .select({ id: modelSampleSources.experimentId })
          .from(modelSampleSources)
          .where(
            and(
              eq(modelSampleSources.modelId, model),
              eq(modelSampleSources.experimentId, experiments.id),
            ),
          ),
      ),
      hasConfirmedAnnotation(imageId, experiments.modelId),
      notExists(held(modelSamples)),
      notExists(held(modelSampleRemovals)),
    ),
  );
}

/** Only ever adds: a photograph marked unclear or excluded later stays where it is. */
async function syncSubscribedSamples(
  model: string,
  db: Executor,
): Promise<number> {
  const photos = await missingPhotos(model, db)
    .orderBy(...eligiblePhotoOrder)
    // Until they are samples, nothing else keeps these images from being collected.
    .for("key share", { of: images });
  if (!photos.length) return 0;
  const { added } = await insertLockedSamples(
    model,
    [...new Map(photos.map((photo) => [photo.digest, photo])).values()],
    [],
    await operationTime(db),
    db,
  );
  return added;
}

/**
 * Brings a model's samples up to date with its sources and every dish onto one side of the split.
 * Answers with how many samples joined. It takes the model's lock, so its caller holds no image's.
 */
export async function reconcileModelCorpus(
  model: string,
  db: Executor,
): Promise<number> {
  await lockCorpus(model, db);
  const added = await syncSubscribedSamples(model, db);
  await convergeDishSplits(model, db);
  return added;
}

/** Reconciles the models that need it, each on its own. One that fails waits for the next pass. */
export async function reconcileCorpora(): Promise<number> {
  const db = await database();
  const behind = await db
    .select({ id: models.id })
    .from(models)
    .where(
      or(
        exists(missingPhotos(models.id, db)),
        exists(
          db
            .select({ id: modelSamples.imageId })
            .from(modelSamples)
            .where(straySamples(models.id)),
        ),
      ),
    )
    .orderBy(models.id);
  let added = 0;
  for (const { id } of behind) {
    try {
      added += await transaction((db) => reconcileModelCorpus(id, db));
    } catch (error) {
      console.error("Model samples were not reconciled", { model: id }, error);
    }
  }
  return added;
}

/** Follows the writes of this process, so that a photograph joins soon after it is confirmed. */
export function enableBackgroundCorpusSync(): void {
  followCorpusSync(
    createDrain(
      async () => {
        await reconcileCorpora();
        return false;
      },
      (error) => console.error("Background corpus sync failed", error),
    ),
  );
}

/**
 * Makes an experiment a source of its model's samples, or no longer one. What it holds already
 * joins at once; what joined before stays when it stops.
 */
export function setModelSampleSource(
  { model, experiment, enabled }: SampleSource,
  db?: Executor,
): Promise<{ added: number }> {
  return inTransaction(db, async (db) => {
    // The experiment before the model, as archiving takes them. Held, it cannot change model.
    const [bound] = await db
      .select({ model: experiments.modelId })
      .from(experiments)
      .where(eq(experiments.id, experiment))
      .for("key share");
    if (!bound)
      throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
    if (bound.model !== model)
      throw new SampleModelMismatchError("Experiment belongs to another model");
    await lockCorpus(model, db);
    if (!enabled) {
      await db
        .delete(modelSampleSources)
        .where(
          and(
            eq(modelSampleSources.modelId, model),
            eq(modelSampleSources.experimentId, experiment),
          ),
        );
      return { added: 0 };
    }
    await db
      .insert(modelSampleSources)
      .values({ modelId: model, experimentId: experiment })
      .onConflictDoNothing();
    return { added: await reconcileModelCorpus(model, db) };
  });
}

/** The experiments of a model, each with whether its photographs join the samples by themselves. */
export async function listModelSampleSources(
  model: string,
  db?: Executor,
): Promise<SampleSourceState[]> {
  return (db ?? (await database()))
    .select({
      experiment: experiments.id,
      name: experiments.name,
      archived: sql<boolean>`${experiments.archivedAt} is not null`,
      enabled: sql<boolean>`${modelSampleSources.experimentId} is not null`,
    })
    .from(experiments)
    .leftJoin(
      modelSampleSources,
      and(
        eq(modelSampleSources.modelId, experiments.modelId),
        eq(modelSampleSources.experimentId, experiments.id),
      ),
    )
    .where(eq(experiments.modelId, model))
    .orderBy(asc(experiments.name));
}
