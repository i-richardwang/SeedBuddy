import { and, eq, inArray, type SQL, type SQLWrapper, sql } from "drizzle-orm";

import {
  CorpusNotFoundError,
  SplitLockedError,
} from "../../domain/corpus/errors";
import type { SampleSplit, SamplesSplit } from "../../domain/corpus/schema";
import type { ImageSplit } from "../../domain/training/schema";
import { dishOf, wholeDishes } from "../images/public";
import {
  type Executor,
  inTransaction,
  mapBatches,
  queryBatches,
} from "../infra/db/client";
import {
  images,
  modelSamples,
  trainingRecordTrainImages,
  trainingSnapshotImages,
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { lockCorpus } from "../models/public";

/**
 * A culture dish is on one side of a model's split. Its photographs show the same seeds on other
 * days, so a version scored on one after training on another would be scored on what it has seen.
 */

function trainedPhotos(model: SQLWrapper | string) {
  return sql`select image_id from ${trainingRecordTrainImages} where model_id=${model}
    union all select image_id from ${trainingSnapshotImages} where model_id=${model} and split='train'`;
}

/** The photographs that keep their dishes in training: trained on by some run, or due to be. */
function trainingSide(model: SQLWrapper | string) {
  return sql`${trainedPhotos(model)}
    union all select image_id from ${modelSamples} where model_id=${model} and split='train'`;
}

function samplesNamed(model: string, digests: string[]) {
  return sql`select image_id from ${modelSamples}
    where ${and(eq(modelSamples.modelId, model), inArray(modelSamples.imageId, digests))}`;
}

/** Whether the model has trained on the dish `image` shows, which can then never validate it. */
export function trainedOnDish(model: string, image: SQLWrapper) {
  return sql<boolean>`${image} in ${wholeDishes(trainedPhotos(model))}`;
}

/** The validation samples whose dish belongs to training. */
export function straySamples(model: SQLWrapper | string): SQL {
  return sql`${modelSamples.modelId}=${model} and ${modelSamples.split}='val'
    and ${modelSamples.imageId} in ${wholeDishes(trainingSide(model))}`;
}

/** How many of the model's samples show the dish of this one, itself included. */
export function countDishSamples(model: string, digest: string, db: Executor) {
  return db.$count(
    modelSamples,
    and(
      eq(modelSamples.modelId, model),
      sql`${modelSamples.imageId} in ${wholeDishes(samplesNamed(model, [digest]))}`,
    ),
  );
}

/**
 * Moves dishes found on both sides, or trained on and still validating, to training as a whole.
 * That happens when two units turn out to be one dish, or a run is recorded after the fact. The
 * caller holds the model's lock.
 */
export async function convergeDishSplits(
  model: string,
  db: Executor,
): Promise<void> {
  const moved = await db
    .update(modelSamples)
    .set({ split: "train" })
    .where(straySamples(model))
    .returning({ digest: modelSamples.imageId });
  if (moved.length) inferenceDemandChanged(db);
}

interface NewSample {
  digest: string;
  /** What a manifest says. A side its dish is already on comes first. */
  split?: ImageSplit;
}

interface Dish {
  key: string;
  split: ImageSplit | null;
  photos: NewSample[];
}

/** Groups photographs by dish, each with the side that earlier samples and runs put it on. */
async function dishesOf(
  model: string,
  photos: readonly NewSample[],
  db: Executor,
): Promise<Dish[]> {
  const digests = photos.map(({ digest }) => digest);
  const keys = await mapBatches(digests, (batch) =>
    db
      .select({ digest: images.id, dish: dishOf(images.id) })
      .from(images)
      .where(inArray(images.id, batch)),
  );
  const named = (batch: string[]) =>
    sql`select id as image_id from ${images} where ${inArray(images.id, batch)}`;
  const sided = sql`(select image_id, split from ${modelSamples} where model_id=${model}
    union all select image_id, 'train' from (${trainedPhotos(model)}) trained) sided`;
  const sides = await mapBatches(digests, (batch) =>
    db
      .select({
        dish: sql<string>`${dishOf(sql`sided.image_id`)} as dish`,
        split: sql<ImageSplit>`case when bool_or(sided.split='train') then 'train' else 'val' end`,
      })
      .from(sided)
      .where(sql`sided.image_id in ${wholeDishes(named(batch))}`)
      .groupBy(sql`dish`),
  );
  const splits = new Map(sides.map(({ dish, split }) => [dish, split]));
  const dishByDigest = new Map(keys.map(({ digest, dish }) => [digest, dish]));
  const dishes = new Map<string, Dish>();
  for (const photo of photos) {
    const key = dishByDigest.get(photo.digest)!;
    const dish = dishes.get(key) ?? {
      key,
      split: splits.get(key) ?? null,
      photos: [],
    };
    dish.photos.push(photo);
    dishes.set(key, dish);
  }
  return [...dishes.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Gives each new sample the side of its dish. A dish that has none takes the manifest's, or else
 * the one its key hashes to. The caller holds the model's lock.
 */
export async function splitNewSamples(
  model: string,
  photos: readonly NewSample[],
  db: Executor,
): Promise<Map<string, ImageSplit>> {
  const dishes = await dishesOf(model, photos, db);
  for (const dish of dishes) {
    if (dish.split) continue;
    const stated = new Set(dish.photos.map(({ split }) => split));
    if (stated.has("train")) dish.split = "train";
    else if (stated.has("val")) dish.split = "val";
  }
  const taken = await db
    .selectDistinct({ split: modelSamples.split })
    .from(modelSamples)
    .where(eq(modelSamples.modelId, model));
  const sides = new Set([
    ...taken.map(({ split }) => split),
    ...dishes.flatMap(({ split }) => split ?? []),
  ]);
  const open = dishes.filter(({ split }) => split === null);
  const alone = sides.size === 0 && open.length === 1;
  for (const dish of open) {
    dish.split =
      Number.parseInt(dish.key.slice(0, 8), 16) % 5 === 0 ? "val" : "train";
    sides.add(dish.split);
  }
  // Both sides need a dish, and the only dish of a new corpus trains.
  const first = open.at(0);
  const last = open.at(-1);
  if (last && !sides.has("val")) last.split = "val";
  if (first && (alone || !sides.has("train"))) first.split = "train";
  return new Map(
    dishes.flatMap(({ split, photos }) =>
      photos.map(({ digest }) => [digest, split!] as const),
    ),
  );
}

/** Moves the dishes of the samples named, with every sample of each. One trained on stays. */
export function setSamplesSplit(
  { model, digests, split }: SamplesSplit,
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
    await lockCorpus(model, db);
    const updated = new Set<string>();
    for (const batch of queryBatches(digests)) {
      const rows = await db
        .update(modelSamples)
        .set({ split })
        .where(
          and(
            eq(modelSamples.modelId, model),
            sql`${modelSamples.imageId} in ${wholeDishes(samplesNamed(model, batch))}`,
            split === "val"
              ? sql`not ${trainedOnDish(model, modelSamples.imageId)}`
              : undefined,
          ),
        )
        .returning({ digest: modelSamples.imageId });
      for (const { digest } of rows) updated.add(digest);
    }
    if (updated.size) inferenceDemandChanged(db);
    return {
      updated: updated.size,
      skipped: [...new Set(digests)].filter((digest) => !updated.has(digest))
        .length,
    };
  });
}

export function setSampleSplit(
  { model, digest, split }: SampleSplit,
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    const { updated, skipped } = await setSamplesSplit(
      { model, digests: [digest], split },
      db,
    );
    if (skipped) {
      const exists = await db.$count(
        modelSamples,
        and(eq(modelSamples.modelId, model), eq(modelSamples.imageId, digest)),
      );
      if (!exists) throw new CorpusNotFoundError("Unknown sample");
      throw new SplitLockedError(
        "This culture dish has a photograph that was used for training, so it cannot validate",
      );
    }
    return { updated };
  });
}
