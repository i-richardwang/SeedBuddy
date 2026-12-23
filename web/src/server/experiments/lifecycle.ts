import { and, eq, sql } from "drizzle-orm";

import { ExperimentRetiredPinError } from "../../domain/experiments/errors";
import type {
  ExperimentRef,
  ExperimentVersionPin,
  ReopenExperiment,
} from "../../domain/experiments/schema";
import { ModelVersionNotFoundError } from "../../domain/models/errors";
import { atFreshOutcome } from "../inference/public";
import {
  type Executor,
  inTransaction,
  operationTime,
  single,
} from "../infra/db/client";
import {
  annotationHeads,
  experimentArchivedImagePins,
  experimentObservationImages,
  experiments,
  images,
  inferenceOutcomes,
  models,
} from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { readModelVersion } from "../models/public";
import {
  assertExperimentActive,
  lockExperiment,
  toExperimentSetup,
} from "./records";

async function writeLifecycle(
  experiment: string,
  changes: Pick<
    Partial<typeof experiments.$inferInsert>,
    "archivedAt" | "pinnedVersionId"
  >,
  db: Executor,
) {
  const row = single(
    await db
      .update(experiments)
      .set(changes)
      .where(eq(experiments.id, experiment))
      .returning(),
    "experiments",
  );
  inferenceDemandChanged(db);
  return toExperimentSetup(row);
}

export function archiveExperiment(
  { experiment }: ExperimentRef,
  db?: Executor,
) {
  return inTransaction(db, async (tx) => {
    const current = await assertExperimentActive(experiment, tx);
    const model = single(
      await tx
        .select({ version: models.currentVersionId })
        .from(models)
        .where(eq(models.id, current.modelId))
        .for("share"),
      "models",
    );
    const archived = await writeLifecycle(
      experiment,
      {
        archivedAt: await operationTime(tx),
        pinnedVersionId: current.pinnedVersionId ?? model.version,
      },
      tx,
    );
    await pinEvidence(experiment, tx);
    return archived;
  });
}

/** Fixes what every photograph reads now, so later changes to a shared image pass it by. */
async function pinEvidence(experiment: string, db: Executor) {
  const photo = experimentObservationImages;
  await db.insert(experimentArchivedImagePins).select(
    db
      .select({
        experimentId: photo.experimentId,
        observationImageId: photo.id,
        archived: sql<boolean>`true`.as("archived"),
        modelId: experiments.modelId,
        imageId: photo.imageId,
        revisionId: annotationHeads.revisionId,
        detection: inferenceOutcomes.document,
        unclear: images.unclear,
      })
      .from(photo)
      .innerJoin(experiments, eq(experiments.id, photo.experimentId))
      .innerJoin(images, eq(images.id, photo.imageId))
      .leftJoin(
        annotationHeads,
        and(
          eq(annotationHeads.imageId, photo.imageId),
          eq(annotationHeads.modelId, experiments.modelId),
          annotationHeads.complete,
        ),
      )
      .leftJoin(
        inferenceOutcomes,
        atFreshOutcome(
          inferenceOutcomes,
          photo.imageId,
          experiments.pinnedVersionId,
        ),
      )
      .where(eq(photo.experimentId, experiment))
      // The builder form would also demand the generated tally.
      .getSQL(),
  );
}

export function unarchiveExperiment(
  { experiment, followDefault = false }: ReopenExperiment,
  db?: Executor,
) {
  return inTransaction(db, async (tx) => {
    const current = await lockExperiment(experiment, tx);
    if (current.archivedAt === null) return current;
    await tx
      .delete(experimentArchivedImagePins)
      .where(eq(experimentArchivedImagePins.experimentId, experiment));
    return writeLifecycle(
      experiment,
      { archivedAt: null, ...(followDefault && { pinnedVersionId: null }) },
      tx,
    );
  });
}

export function setExperimentVersionPin(
  { experiment, versionId }: ExperimentVersionPin,
  db?: Executor,
) {
  return inTransaction(db, async (tx) => {
    const current = await assertExperimentActive(experiment, tx);
    if (current.pinnedVersionId === versionId) return current;
    if (versionId !== null) {
      await tx
        .select({ id: models.id })
        .from(models)
        .where(eq(models.id, current.modelId))
        .for("share");
      const version = await readModelVersion(versionId, tx);
      if (version?.modelId !== current.modelId)
        throw new ModelVersionNotFoundError(
          `Unknown version for ${current.modelId}: ${versionId}`,
        );
      if (!version.artifact || version.retiredAt)
        throw new ExperimentRetiredPinError(
          `Cannot pin a retired version: ${versionId}`,
        );
    }
    return writeLifecycle(experiment, { pinnedVersionId: versionId }, tx);
  });
}
