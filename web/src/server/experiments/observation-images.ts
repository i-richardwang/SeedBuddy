import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { unitIsOnBench } from "../../domain/experiments/culture-events";
import {
  ExperimentObservationImageConflictError,
  ExperimentObservationImageNotFoundError,
  ImageStorageConflictError,
  ObservationImageConflictError,
  overtaken,
} from "../../domain/experiments/errors";
import type { Unit } from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  ObservationImageAssignment,
  ObservationImageAssignmentResult,
  ObservationImageRef,
  ObservationRecord,
  UnitPhoto,
} from "../../domain/experiments/schema";
import { InferenceAttemptConflictError } from "../../domain/inference/errors";
import { lockImage, markImagesUnclear } from "../images/public";
import {
  effectiveExperimentVersion,
  retryInferenceTask,
} from "../inference/public";
import { corpusSyncChanged } from "../infra/corpus-sync";
import {
  among,
  type Executor,
  inTransaction,
  queryBatches,
} from "../infra/db/client";
import {
  experimentObservationImages,
  experimentObservations,
  experiments,
  experimentUnits,
  images,
  models,
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { addInboxPhoto, releasePlacedPhotos } from "../photos/public";
import { joinDishes } from "./dishes";
import { createObservation } from "./observations";
import {
  assertExperimentActive,
  atImageObservation,
  atImageUnit,
  atObservationImage,
  listObservations,
  recordsIn,
  requireObservation,
  requireUnits,
} from "./records";

interface HeldPhoto {
  digest: string;
  filename: string;
}

/** The photograph each unit holds on a day. The caller holds the experiment's lock. */
async function heldPhotos(
  day: { experimentId: string; observationId: string },
  units: readonly string[],
  db: Executor,
): Promise<Map<string, HeldPhoto>> {
  const rows = await db
    .select({
      unit: experimentObservationImages.unitId,
      digest: experimentObservationImages.imageId,
      filename: experimentObservationImages.filename,
    })
    .from(experimentObservationImages)
    .where(
      recordsIn(experimentObservationImages, day.experimentId, {
        units: { units },
        observation: day.observationId,
      }),
    );
  return new Map(rows.map(({ unit, ...photo }) => [unit, photo]));
}

/** A photo names the one it replaces, and must not replace another one unseen. */
function refuseOvertaken(
  photos: readonly UnitPhoto[],
  held: ReadonlyMap<string, HeldPhoto>,
  units: readonly Unit[],
): void {
  const moved = new Set(
    photos
      .filter(
        ({ unit, replaces }) => replaces !== (held.get(unit)?.digest ?? null),
      )
      .map(({ unit }) => unit),
  );
  if (moved.size > 0)
    throw overtaken(
      "photos",
      units.filter(({ id }) => moved.has(id)),
    );
}

export async function recordObservation(
  { images: photos, ...request }: ObservationRecord,
  db?: Executor,
  owner?: string,
): Promise<ExperimentObservation> {
  return inTransaction(db, async (db) => {
    const observation = await createObservation(request, db);
    if (photos.length === 0) return observation;
    const assigned = await assignObservationImages(
      {
        experiment: request.experiment,
        observation: observation.id,
        images: photos,
      },
      db,
      owner,
    );
    return assigned.observation;
  });
}

/**
 * Gives photographs to units on a day, all of them or none. A photograph taken off its unit goes to
 * the owner's inbox: with nothing else referring to it, it would be collected.
 */
export async function assignObservationImages(
  value: ObservationImageAssignment,
  db?: Executor,
  owner?: string,
): Promise<ObservationImageAssignmentResult> {
  const {
    experiment: experimentId,
    observation: observationId,
    images: assignments,
  } = value;
  return inTransaction(db, async (db) => {
    await assertExperimentActive(experimentId, db);
    const unitIds = assignments.map((assignment) => assignment.unit);
    if (new Set(unitIds).size !== unitIds.length) {
      throw new ObservationImageConflictError(
        "Two images cannot be assigned to the same unit",
      );
    }
    const digests = [
      ...new Set(assignments.map((assignment) => assignment.digest)),
    ].sort();
    if (digests.length !== assignments.length) {
      throw new ObservationImageConflictError(
        "The same image is assigned twice",
      );
    }

    const observations = await listObservations(experimentId, db);
    const observation = requireObservation(observations, observationId);
    const units = await requireUnits(experimentId, unitIds, db);
    const unavailable = units.filter(
      (unit) => !unitIsOnBench(unit.events, observations, observation),
    );
    if (unavailable.length > 0) {
      throw new ObservationImageConflictError(
        `Images cannot be assigned to units that left the bench before this observation: ${unavailable.map((unit) => unit.code).join(", ")}`,
      );
    }

    const held = await heldPhotos({ experimentId, observationId }, unitIds, db);
    refuseOvertaken(assignments, held, units);
    const displaced = [...held.values()].filter(
      ({ digest }) => !digests.includes(digest),
    );
    // In one order with every other writer, the photos on their way to the inbox included.
    const touched = [...digests, ...displaced.map(({ digest }) => digest)];
    for (const digest of touched.sort()) await lockImage(digest, db);
    const stored = await db
      .select({ id: images.id })
      .from(images)
      .where(among(images.id, digests));
    if (stored.length !== digests.length) {
      throw new ImageStorageConflictError(
        "Some images are no longer stored; upload them again",
      );
    }

    await db.delete(experimentObservationImages).where(
      recordsIn(experimentObservationImages, experimentId, {
        units: { units: unitIds },
        observation: observationId,
      }),
    );

    const used = await db
      .select({
        digest: experimentObservationImages.imageId,
        filename: experimentObservationImages.filename,
        unit: experimentUnits.code,
        observedOn: experimentObservations.observedOn,
      })
      .from(experimentObservationImages)
      .innerJoin(experimentUnits, atImageUnit())
      .innerJoin(experimentObservations, atImageObservation())
      .where(
        and(
          eq(experimentObservationImages.experimentId, experimentId),
          among(experimentObservationImages.imageId, digests),
        ),
      );
    if (used.length > 0) {
      throw new ExperimentObservationImageConflictError(
        used.map((row) => ({
          digest: row.digest,
          filename: row.filename,
          unit: row.unit,
          observedOn: row.observedOn,
        })),
      );
    }

    for (const batch of queryBatches(assignments))
      await db.insert(experimentObservationImages).values(
        batch.map((assignment) => ({
          experimentId,
          id: randomUUID(),
          unitId: assignment.unit,
          observationId,
          imageId: assignment.digest,
          filename: assignment.filename,
        })),
      );
    inferenceDemandChanged(db);
    corpusSyncChanged(db);
    if (owner) {
      await releasePlacedPhotos(owner, digests, db);
      for (const photo of displaced) await addInboxPhoto(owner, photo, db);
    }
    // Last, because it may reach into other experiments and lets in one writer at a time. Every
    // write to the photographs' own rows waits for it, since another writer may be joining them.
    await joinDishes(digests, db);
    // Unclear status is keyed by image digest, so it persists if the image is moved.
    await markImagesUnclear(
      assignments
        .filter((assignment) => assignment.unclear)
        .map((assignment) => assignment.digest),
      db,
    );
    return {
      observation: requireObservation(
        await listObservations(experimentId, db),
        observationId,
      ),
      assigned: assignments.length,
    };
  });
}

export async function unassignObservationImage(
  value: ObservationImageRef,
  db?: Executor,
  inboxOwner?: string,
): Promise<void> {
  const { experiment: experimentId, observationImage: observationImageId } =
    value;
  await inTransaction(db, async (db) => {
    await assertExperimentActive(experimentId, db);
    const [row] = await db
      .delete(experimentObservationImages)
      .where(atObservationImage(experimentId, observationImageId))
      .returning({
        digest: experimentObservationImages.imageId,
        filename: experimentObservationImages.filename,
      });
    if (!row) {
      throw new ExperimentObservationImageNotFoundError(
        `Unknown observation image: ${observationImageId}`,
      );
    }
    if (inboxOwner) await addInboxPhoto(inboxOwner, row, db);
  });
}

export async function retryObservationImageAnalysis(
  ref: ObservationImageRef,
  db?: Executor,
): Promise<void> {
  await inTransaction(db, async (db) => {
    await assertExperimentActive(ref.experiment, db);
    const [image] = await db
      .select({
        digest: experimentObservationImages.imageId,
        versionId: effectiveExperimentVersion,
      })
      .from(experimentObservationImages)
      .innerJoin(
        experiments,
        eq(experiments.id, experimentObservationImages.experimentId),
      )
      .innerJoin(models, eq(models.id, experiments.modelId))
      .where(atObservationImage(ref.experiment, ref.observationImage));
    if (!image) {
      throw new ExperimentObservationImageNotFoundError(
        `Unknown observation image: ${ref.observationImage}`,
      );
    }
    if (!image.versionId) {
      throw new InferenceAttemptConflictError(
        "Experiment has no active model version to retry",
      );
    }
    await retryInferenceTask(
      {
        digest: image.digest,
        versionId: image.versionId,
      },
      db,
    );
  });
}
