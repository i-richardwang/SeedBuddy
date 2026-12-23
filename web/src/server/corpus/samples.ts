import {
  and,
  asc,
  eq,
  inArray,
  lt,
  lte,
  not,
  notExists,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  CorpusNotFoundError,
  SampleModelMismatchError,
  SplitLockedError,
} from "../../domain/corpus/errors";
import type {
  AddSamples,
  ObservationPhotographs,
} from "../../domain/corpus/schema";
import {
  CULTURE_EVENT_TYPES,
  cultureEventExcludesFromAnalysis,
  TERMINAL_CULTURE_EVENT_TYPES,
} from "../../domain/experiments/culture-events";
import { ExperimentObservationImageNotFoundError } from "../../domain/experiments/errors";
import type {
  ObservationImageRef,
  ObservationRef,
} from "../../domain/experiments/schema";
import type { ImageSplit } from "../../domain/training/schema";
import { lockImage } from "../images/public";
import {
  type Executor,
  inTransaction,
  operationTime,
} from "../infra/db/client";
import {
  experimentCultureEvents,
  experimentObservationImages,
  experimentObservations,
  experiments,
  images,
  modelSampleRemovals,
  modelSamples,
  modelSampleTagItems,
  trainingRecordTrainImages,
  trainingSnapshotImages,
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { documentDigest } from "../infra/digest";
import { lockCorpus } from "../models/public";
import { releasePlacedPhotos } from "../photos/public";
import { insertModelTag, resolveTags } from "./tags";

export function sampleOrder() {
  return [
    asc(modelSamples.addedAt),
    asc(modelSamples.filename),
    asc(modelSamples.imageId),
  ];
}
export function trainedWith(
  model: SQLWrapper | string,
  image: SQLWrapper | string,
) {
  return sql<boolean>`(exists(select 1 from ${trainingRecordTrainImages} where ${trainingRecordTrainImages.modelId}=${model} and ${trainingRecordTrainImages.imageId}=${image}) or exists(select 1 from ${trainingSnapshotImages} where ${trainingSnapshotImages.modelId}=${model} and ${trainingSnapshotImages.imageId}=${image} and ${trainingSnapshotImages.split}='train'))`;
}
export function withTags(tagIds: string[] | undefined) {
  return tagIds?.length
    ? sql`exists(select 1 from ${modelSampleTagItems} where ${modelSampleTagItems.modelId}=${modelSamples.modelId} and ${modelSampleTagItems.imageId}=${modelSamples.imageId} and ${inArray(modelSampleTagItems.tagId, tagIds)})`
    : undefined;
}
function describeObservationImage({
  experiment,
  observationImage,
}: ObservationImageRef): string {
  return `${experiment}/${observationImage}`;
}

function atObservationImage({
  experiment,
  observationImage,
}: ObservationImageRef) {
  return and(
    eq(experimentObservationImages.experimentId, experiment),
    eq(experimentObservationImages.id, observationImage),
  );
}

interface ObservedImage {
  digest: string;
  filename: string;
  modelId: string;
}

const excludingTypes = CULTURE_EVENT_TYPES.filter(
  cultureEventExcludesFromAnalysis,
);

/** The photographs `within` that count: neither unclear nor on a day a culture event excludes. */
export function eligibleExperimentPhotos(db: Executor, within?: SQL) {
  const cell = experimentObservationImages;
  const photoObs = alias(experimentObservations, "photo_obs");
  const eventObs = alias(experimentObservations, "event_obs");
  return observedImages(db)
    .innerJoin(images, eq(images.id, cell.imageId))
    .innerJoin(
      photoObs,
      and(
        eq(photoObs.experimentId, cell.experimentId),
        eq(photoObs.id, cell.observationId),
      ),
    )
    .where(
      and(
        within,
        eq(images.unclear, false),
        notExists(
          db
            .select({ id: experimentCultureEvents.id })
            .from(experimentCultureEvents)
            .innerJoin(
              eventObs,
              and(
                eq(eventObs.experimentId, experimentCultureEvents.experimentId),
                eq(eventObs.id, experimentCultureEvents.observationId),
              ),
            )
            .where(
              and(
                eq(experimentCultureEvents.experimentId, cell.experimentId),
                eq(experimentCultureEvents.unitId, cell.unitId),
                or(
                  and(
                    inArray(experimentCultureEvents.type, excludingTypes),
                    lte(eventObs.observedOn, photoObs.observedOn),
                  ),
                  and(
                    inArray(
                      experimentCultureEvents.type,
                      TERMINAL_CULTURE_EVENT_TYPES,
                    ),
                    lt(eventObs.observedOn, photoObs.observedOn),
                  ),
                ),
              ),
            ),
        ),
      ),
    );
}

function observedImages(db: Executor) {
  return db
    .select({
      experimentId: experimentObservationImages.experimentId,
      observationImageId: experimentObservationImages.id,
      digest: experimentObservationImages.imageId,
      filename: experimentObservationImages.filename,
      modelId: experiments.modelId,
    })
    .from(experimentObservationImages)
    .innerJoin(
      experiments,
      eq(experiments.id, experimentObservationImages.experimentId),
    )
    .$dynamic();
}

async function resolveObservationImages(
  { experiment, observation }: ObservationRef,
  db: Executor,
): Promise<ObservedImage[]> {
  const observed = await observedImages(db).where(
    and(
      eq(experimentObservationImages.experimentId, experiment),
      eq(experimentObservationImages.observationId, observation),
    ),
  );
  if (!observed.length) {
    throw new ExperimentObservationImageNotFoundError(
      `The observation holds no photographs: ${experiment}/${observation}`,
    );
  }
  return observed;
}

async function resolveObservedImages(
  images: ObservationPhotographs,
  db: Executor,
): Promise<ObservedImage[]> {
  if (!Array.isArray(images)) return resolveObservationImages(images, db);
  const rows = await observedImages(db).where(
    or(...images.map(atObservationImage)),
  );
  const byRef = new Map(
    rows.map((row) => [
      describeObservationImage({
        experiment: row.experimentId,
        observationImage: row.observationImageId,
      }),
      row,
    ]),
  );
  const missing = images.filter(
    (image) => !byRef.has(describeObservationImage(image)),
  );
  if (missing.length > 0) {
    throw new ExperimentObservationImageNotFoundError(
      `Not experiment observation images: ${missing.map(describeObservationImage).join(", ")}`,
    );
  }
  return images.map((image) => byRef.get(describeObservationImage(image))!);
}

type Photo = { digest: string; filename: string; split?: ImageSplit };
function isPhotoList(
  source: AddSamples["images"],
): source is Extract<AddSamples["images"], { digest: string }[]> {
  return Array.isArray(source) && source.every((photo) => "digest" in photo);
}

interface SplitGroup {
  /** Hex digest that picks the side a new group takes. */
  key: string;
  digests: string[];
  /** Sides that earlier photographs of the same units are on or were trained on. */
  sides: Set<ImageSplit>;
}

/**
 * Photographs of one unit show the same dish on different days, so splitting them would validate
 * a model on dishes it trained on. Each unit of this model's experiments is one group, and a
 * photograph used in two experiments joins its units. Any other photograph is a group of its own.
 */
async function splitGroups(
  model: string,
  digests: string[],
  db: Executor,
): Promise<SplitGroup[]> {
  const photo = experimentObservationImages;
  const sibling = alias(experimentObservationImages, "sibling");
  const rows = await db
    .selectDistinct({
      digest: photo.imageId,
      experimentId: photo.experimentId,
      unitId: photo.unitId,
      side: sql<ImageSplit | null>`case when ${trainedWith(model, sibling.imageId)} then 'train' else ${modelSamples.split} end`,
    })
    .from(photo)
    .innerJoin(experiments, eq(experiments.id, photo.experimentId))
    .innerJoin(
      sibling,
      and(
        eq(sibling.experimentId, photo.experimentId),
        eq(sibling.unitId, photo.unitId),
      ),
    )
    .leftJoin(
      modelSamples,
      and(
        eq(modelSamples.modelId, model),
        eq(modelSamples.imageId, sibling.imageId),
      ),
    )
    .where(and(eq(experiments.modelId, model), inArray(photo.imageId, digests)))
    .orderBy(photo.experimentId, photo.unitId, photo.imageId);
  const parents = new Map<string, string>();
  const root = (key: string): string => {
    const parent = parents.get(key);
    return parent === undefined ? key : root(parent);
  };
  for (const { digest, experimentId, unitId } of rows) {
    const joined = root(digest);
    const unit = root(documentDigest([experimentId, unitId]));
    if (joined !== unit) parents.set(joined, unit);
  }
  const groups = new Map<string, SplitGroup>();
  for (const digest of digests) {
    const key = root(digest);
    const group = groups.get(key);
    if (group) group.digests.push(digest);
    else groups.set(key, { key, digests: [digest], sides: new Set() });
  }
  for (const { digest, side } of rows)
    if (side) groups.get(root(digest))!.sides.add(side);
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

// Callers hold the model lock and have validated the tags and locked image digests.
export async function insertLockedSamples(
  model: string,
  photos: Photo[],
  tagIds: string[],
  addedAt: Date,
  db: Executor,
) {
  if (!photos.length) return { added: 0, existing: 0 };
  const digests = photos.map((photo) => photo.digest);
  const trained = await db
    .select({ digest: images.id })
    .from(images)
    .where(and(inArray(images.id, digests), trainedWith(model, images.id)));
  const locked = new Set(trained.map((row) => row.digest));
  // The model lock serializes allocation. Count explicit imports, previous assignments and
  // dishes that already have a side first, then fill a missing side using only new groups.
  const [existing, sides] = await Promise.all([
    db
      .select({ digest: modelSamples.imageId, split: modelSamples.split })
      .from(modelSamples)
      .where(
        and(
          eq(modelSamples.modelId, model),
          inArray(modelSamples.imageId, digests),
        ),
      ),
    db
      .selectDistinct({ split: modelSamples.split })
      .from(modelSamples)
      .where(eq(modelSamples.modelId, model)),
  ]);
  const splits = new Map(existing.map((row) => [row.digest, row.split]));
  for (const { digest, split } of photos) {
    if (splits.has(digest)) continue;
    if (locked.has(digest)) splits.set(digest, "train");
    else if (split) splits.set(digest, split);
  }
  const assign = (group: string[], split: ImageSplit) => {
    for (const digest of group) splits.set(digest, split);
  };
  const automatic: Pick<SplitGroup, "key" | "digests">[] = [];
  for (const { key, digests: group, sides } of await splitGroups(
    model,
    digests,
    db,
  )) {
    const open = group.filter((digest) => !splits.has(digest));
    if (!open.length) continue;
    for (const digest of group) {
      const split = splits.get(digest);
      if (split) sides.add(split);
    }
    // New photographs join their dish. A dish found on both sides counts as training.
    if (sides.has("train")) assign(open, "train");
    else if (sides.has("val")) assign(open, "val");
    else automatic.push({ key, digests: open });
  }
  const assigned = new Set([
    ...sides.map((row) => row.split),
    ...splits.values(),
  ]);
  const singleNew = assigned.size === 0 && automatic.length === 1;
  for (const { key, digests } of automatic) {
    const bucket = Number.parseInt(key.slice(0, 8), 16) % 5;
    const split = bucket === 0 ? "val" : "train";
    assign(digests, split);
    assigned.add(split);
  }
  const first = automatic.at(0),
    last = automatic.at(-1);
  if (last && !assigned.has("val")) assign(last.digests, "val");
  // A new corpus of one image or one dish starts on the training side.
  if (first && (singleNew || !assigned.has("train")))
    assign(first.digests, "train");
  const created = await db
    .insert(modelSamples)
    .values(
      photos.map(({ digest, filename }) => ({
        modelId: model,
        imageId: digest,
        filename,
        addedAt,
        split: splits.get(digest)!,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: modelSamples.imageId });
  for (const tagId of new Set(tagIds))
    await db
      .insert(modelSampleTagItems)
      .values(digests.map((imageId) => ({ modelId: model, imageId, tagId })))
      .onConflictDoNothing();
  // Adding a photograph takes back its removal.
  await db
    .delete(modelSampleRemovals)
    .where(
      and(
        eq(modelSampleRemovals.modelId, model),
        inArray(modelSampleRemovals.imageId, digests),
      ),
    );
  if (created.length) inferenceDemandChanged(db);
  return { added: created.length, existing: digests.length - created.length };
}

/** An image a run trained on can never validate, so it leaves the validation side. Callers hold the model lock. */
export async function reserveTrainedSamples(model: string, db: Executor) {
  await db
    .update(modelSamples)
    .set({ split: "train" })
    .where(
      and(
        eq(modelSamples.modelId, model),
        eq(modelSamples.split, "val"),
        trainedWith(model, modelSamples.imageId),
      ),
    );
}

export function addModelSamples(
  { model, images: source, tagIds = [], tagName }: AddSamples,
  db?: Executor,
  owner?: string,
) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    let photos: Photo[];
    if (isPhotoList(source)) photos = source;
    else {
      const observed =
        !Array.isArray(source) && !("observation" in source)
          ? await eligibleExperimentPhotos(
              db,
              eq(experimentObservationImages.experimentId, source.experiment),
            )
          : await resolveObservedImages(source, db);
      if (!observed.length)
        throw new ExperimentObservationImageNotFoundError(
          "The experiment holds no photographs",
        );
      if (observed.some((p) => p.modelId !== model))
        throw new SampleModelMismatchError(
          "Experiment belongs to another model",
        );
      photos = observed;
    }
    await resolveTags(model, tagIds, db);
    const unique = [...new Map(photos.map((p) => [p.digest, p])).values()].sort(
      (a, b) => a.digest.localeCompare(b.digest),
    );
    if (!unique.length) return { added: 0, existing: 0 };
    const digests = unique.map((p) => p.digest);
    for (const digest of digests) await lockImage(digest, db);
    const stored = await db
      .select({ id: images.id })
      .from(images)
      .where(inArray(images.id, digests));
    if (stored.length !== digests.length)
      throw new CorpusNotFoundError("Unknown image");
    const at = await operationTime(db);
    const ids = tagName
      ? [...tagIds, (await insertModelTag(model, tagName, at, db)).id]
      : tagIds;
    const result = await insertLockedSamples(model, unique, ids, at, db);
    if (owner) await releasePlacedPhotos(owner, digests, db);
    return result;
  });
}

/** What is removed here stays out until somebody adds it again: `syncSubscribedSamples` leaves it be. */
export function removeModelSamples(
  { model, digests }: { model: string; digests: string[] },
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    const removed = await db
      .delete(modelSamples)
      .where(
        and(
          eq(modelSamples.modelId, model),
          inArray(modelSamples.imageId, digests),
        ),
      )
      .returning({ id: modelSamples.imageId });
    if (removed.length)
      await db
        .insert(modelSampleRemovals)
        .values(removed.map(({ id }) => ({ modelId: model, imageId: id })));
    return {
      removed: removed.length,
      absent: new Set(digests).size - removed.length,
    };
  });
}
export function setSampleSplit(
  {
    model,
    digest,
    split,
  }: { model: string; digest: string; split: ImageSplit },
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    const { skipped } = await setSamplesSplit(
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
        "This image has already been used for training",
      );
    }
    return null;
  });
}

export function setSamplesSplit(
  {
    model,
    digests,
    split,
  }: {
    model: string;
    digests: string[];
    split: ImageSplit;
  },
  executor?: Executor,
) {
  return inTransaction(executor, async (db) => {
    await lockCorpus(model, db);
    const updated = await db
      .update(modelSamples)
      .set({ split })
      .where(
        and(
          eq(modelSamples.modelId, model),
          inArray(modelSamples.imageId, digests),
          split === "val"
            ? not(trainedWith(model, modelSamples.imageId))
            : undefined,
        ),
      )
      .returning({ digest: modelSamples.imageId });
    if (updated.length) inferenceDemandChanged(db);
    return {
      updated: updated.length,
      skipped: new Set(digests).size - updated.length,
    };
  });
}
