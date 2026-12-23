import { and, eq, sql } from "drizzle-orm";

import type { AnnotationRef } from "../../domain/annotation/schema";
import type { SampleFilters } from "../../domain/corpus/filters";
import { imageSteps } from "../../domain/images/steps";
import {
  annotationImageName,
  pendingImageMembers,
  taskImageMembers,
} from "../annotations/public";
import { corpusNavigation } from "../corpus/public";
import { atImageObservation, atImageUnit } from "../experiments/public";
import { imageDishState } from "../images/public";
import { currentTaskStatus, runnableVersion } from "../inference/public";
import { snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experimentObservations,
  experiments,
  experimentUnits,
  images,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";
import { toModel } from "../models/public";
import { readReview } from "../readings/public";
import { imageStamp } from "./stamps";

export function annotationImage({
  queue,
  task,
  version,
  modelId,
  digest,
  ...filters
}: AnnotationRef &
  SampleFilters & { queue?: "pending"; task?: string; version?: string }) {
  const ref = { modelId, digest };
  return snapshot(async (db) => {
    let steps = null;
    if (task) {
      steps = imageSteps(await taskImageMembers(modelId, task, db), digest);
      if (!steps) return null;
    } else if (queue) {
      steps = imageSteps(
        await pendingImageMembers(modelId, db, digest),
        digest,
      );
    }
    const corpus = await corpusNavigation(
      modelId,
      digest,
      filters,
      db,
      !task && !queue,
    );
    const provenance = await db
      .select({
        experiment: experiments.id,
        name: experiments.name,
        unit: experimentUnits.id,
        code: experimentUnits.code,
        observation: experimentObservations.id,
        observedOn: experimentObservations.observedOn,
      })
      .from(experimentObservationImages)
      .innerJoin(
        experiments,
        eq(experiments.id, experimentObservationImages.experimentId),
      )
      .innerJoin(experimentUnits, atImageUnit())
      .innerJoin(experimentObservations, atImageObservation())
      .where(
        and(
          eq(experiments.modelId, modelId),
          eq(experimentObservationImages.imageId, digest),
        ),
      )
      .orderBy(
        experiments.name,
        experimentObservations.observedOn,
        experimentUnits.code,
      );
    const filename =
      corpus?.sample.filename ??
      (await annotationImageName(ref.modelId, ref.digest, db));
    const [binding] = await db
      .select({
        model: models,
        unclear: images.unclear,
        width: images.width,
        height: images.height,
        dishAnalysis: images.dishAnalysis,
        dishOverride: images.dishOverride,
        version: modelVersions.id,
        runnable: runnableVersion(
          sql`coalesce(${modelVersions.id}, ${models.currentVersionId})`,
        ),
      })
      .from(models)
      .innerJoin(images, eq(images.id, ref.digest))
      .leftJoin(
        modelVersions,
        and(
          eq(modelVersions.modelId, models.id),
          eq(modelVersions.id, version ?? ""),
        ),
      )
      .where(eq(models.id, ref.modelId));
    if (!binding) return null;
    const current = binding.model.currentVersionId;
    const selectedVersionId = binding.version;
    const review = await readReview(
      ref,
      filename,
      db,
      selectedVersionId ?? current,
    );
    if (!review) return null;
    const { runnable } = binding;
    const [inference] = runnable
      ? await db
          .select({
            status: currentTaskStatus(),
            error: inferenceTasks.error,
          })
          .from(inferenceTasks)
          .where(
            and(
              eq(inferenceTasks.imageId, digest),
              eq(inferenceTasks.modelVersionId, runnable),
            ),
          )
      : [];
    const waiting =
      !!runnable &&
      (inference?.status
        ? inference.status === "running" || inference.status === "queued"
        : runnable === current &&
          !!corpus &&
          !review.complete &&
          review.detection === null);

    return {
      stamp: await imageStamp(ref, selectedVersionId ?? current, db),
      review: { ...review, validation: corpus?.sample.split === "val" },
      waiting,
      failure:
        runnable && inference?.status === "failed"
          ? { versionId: runnable, error: inference.error }
          : null,
      selectedVersionId,
      corpus,
      model: toModel(binding.model),
      dish: imageDishState(binding),
      unclear: binding.unclear,
      queue: steps,
      provenance,
    };
  });
}
