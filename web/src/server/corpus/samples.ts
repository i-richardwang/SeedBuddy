import {
  and,
  asc,
  eq,
  inArray,
  lt,
  lte,
  notExists,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  CorpusNotFoundError,
  SampleModelMismatchError,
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
  mapBatches,
  operationTime,
  queryBatches,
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
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { lockCorpus } from "../models/public";
import { releasePlacedPhotos } from "../photos/public";
import { splitNewSamples } from "./splits";
import { insertModelTag, resolveTags } from "./tags";

export function sampleOrder() {
  return [
    asc(modelSamples.addedAt),
    asc(modelSamples.filename),
    asc(modelSamples.imageId),
  ];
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
const photoObs = alias(experimentObservations, "photo_obs");

/** Deterministic order across multi-observation digests returned by `eligibleExperimentPhotos`. */
export const eligiblePhotoOrder = [
  asc(experimentObservationImages.imageId),
  asc(photoObs.observedOn),
  asc(experimentObservationImages.experimentId),
  asc(experimentObservationImages.id),
];

/** The photographs `within` that count: neither unclear nor on a day a culture event excludes. */
export function eligibleExperimentPhotos(db: Executor, within?: SQL) {
  const cell = experimentObservationImages;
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
  const rows = await mapBatches(images, (batch) =>
    observedImages(db).where(or(...batch.map(atObservationImage))),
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

// Callers hold the model lock and have validated the tags and locked image digests.
export async function insertLockedSamples(
  model: string,
  photos: Photo[],
  tagIds: string[],
  addedAt: Date,
  db: Executor,
) {
  const splits = await splitNewSamples(model, photos, db);
  const digests = photos.map((photo) => photo.digest);
  const created = await mapBatches(photos, (batch) =>
    db
      .insert(modelSamples)
      .values(
        batch.map(({ digest, filename }) => ({
          modelId: model,
          imageId: digest,
          filename,
          addedAt,
          split: splits.get(digest)!,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: modelSamples.imageId }),
  );
  for (const batch of queryBatches(digests)) {
    for (const tagId of new Set(tagIds))
      await db
        .insert(modelSampleTagItems)
        .values(batch.map((imageId) => ({ modelId: model, imageId, tagId })))
        .onConflictDoNothing();
    // Adding a photograph takes back its removal.
    await db
      .delete(modelSampleRemovals)
      .where(
        and(
          eq(modelSampleRemovals.modelId, model),
          inArray(modelSampleRemovals.imageId, batch),
        ),
      );
  }
  if (created.length) inferenceDemandChanged(db);
  return { added: created.length, existing: digests.length - created.length };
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
    const stored = await mapBatches(digests, (batch) =>
      db
        .select({ id: images.id })
        .from(images)
        .where(inArray(images.id, batch)),
    );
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

/** What is removed here stays out until somebody adds it again: no source brings it back. */
export function removeModelSamples(
  { model, digests }: { model: string; digests: string[] },
  db?: Executor,
) {
  return inTransaction(db, async (db) => {
    await lockCorpus(model, db);
    const removed = await mapBatches(digests, (batch) =>
      db
        .delete(modelSamples)
        .where(
          and(
            eq(modelSamples.modelId, model),
            inArray(modelSamples.imageId, batch),
          ),
        )
        .returning({ id: modelSamples.imageId }),
    );
    for (const batch of queryBatches(removed))
      await db
        .insert(modelSampleRemovals)
        .values(batch.map(({ id }) => ({ modelId: model, imageId: id })))
        .onConflictDoNothing();
    return {
      removed: removed.length,
      absent: new Set(digests).size - removed.length,
    };
  });
}
