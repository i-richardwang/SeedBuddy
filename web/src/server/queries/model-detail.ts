import { and, desc, eq, inArray, isNull } from "drizzle-orm";

import type {
  ModelDetail,
  ModelTab,
  VersionComparison,
  VersionComparisonImages,
  VersionOverview,
} from "../../domain/models/read-model";
import {
  activeAnnotationRuns,
  changesetSummaries,
  changesetTask,
  pendingImageCount,
  pendingImageQueue,
} from "../annotations/public";
import {
  eligibleExperimentPhotos,
  listModelTags,
  listSampleOverviews,
} from "../corpus/public";
import {
  effectiveExperimentVersion,
  runnableVersion,
} from "../inference/public";
import { type Executor, operationTime, snapshot } from "../infra/db/client";
import {
  experimentObservations,
  experiments,
  experimentUnits,
  models,
  modelVersions,
} from "../infra/db/schema";
import {
  modelRecordCounts,
  toModel,
  toModelRecords,
  toModelVersion,
} from "../models/public";
import { findVersionComparisons } from "./find-version-comparisons";
import { experimentChildCount } from "./list-experiment-overviews";
import {
  confirmedSampleCounts,
  medianTrainingFrame,
} from "./list-model-overviews";
import { listTrainingRunOverviews } from "./list-training-run-overviews";
import { modelStamp } from "./stamps";
import { reviewedSinceLastRun, trainingReadiness } from "./training-readiness";

type LoadedModel = ModelDetail<{
  activeRuns: Awaited<ReturnType<typeof activeAnnotationRuns>>;
  tasks: Awaited<ReturnType<typeof changesetSummaries>>;
  images: Awaited<ReturnType<typeof pendingImageQueue>>;
  task: Awaited<ReturnType<typeof changesetTask>>;
}>;

export function modelDetail(
  modelId: string,
  user: string,
  suppliedAt?: Date,
  tab?: "versions",
): Promise<Extract<LoadedModel, { tab: "versions" }> | null>;
export function modelDetail<T extends ModelTab>(
  modelId: string,
  user: string,
  suppliedAt: Date | undefined,
  tab: T,
  task?: string,
): Promise<Extract<LoadedModel, { tab: T }> | null>;
export async function modelDetail(
  modelId: string,
  user: string,
  suppliedAt?: Date,
  tab: ModelTab = "versions",
  taskId?: string,
): Promise<LoadedModel | null> {
  return snapshot(async (db) => {
    const [row] = await db
      .select({
        model: models,
        runnable: runnableVersion(models.currentVersionId),
        pendingImages: pendingImageCount(modelId, db),
        ...modelRecordCounts(models.id, db),
      })
      .from(models)
      .where(eq(models.id, modelId));
    if (!row) return null;
    const at = await operationTime(db, suppliedAt);
    const header = {
      stamp: await modelStamp(modelId, tab, at, db),
      model: toModel(row.model),
      records: toModelRecords(row),
      aiReview: {
        pendingImages: row.pendingImages,
      },
    };
    if (tab === "review") {
      const [activeRuns, tasks, images, task] = await Promise.all([
        activeAnnotationRuns(modelId, db),
        changesetSummaries(modelId, db),
        pendingImageQueue(modelId, db),
        taskId ? changesetTask(modelId, taskId, db) : null,
      ]);
      return { ...header, tab, activeRuns, tasks, images, task };
    }
    const experimentScope = eq(experiments.modelId, modelId);
    if (tab === "experiments") {
      const linked = await db
        .select({
          id: experiments.id,
          name: experiments.name,
          archivedAt: experiments.archivedAt,
          pinnedVersionId: experiments.pinnedVersionId,
          effectiveVersionId: effectiveExperimentVersion,
          units: experimentChildCount(experimentUnits),
          observations: experimentChildCount(experimentObservations),
        })
        .from(experiments)
        .innerJoin(models, eq(models.id, experiments.modelId))
        .where(experimentScope)
        .orderBy(experiments.name);
      return {
        ...header,
        tab,
        experiments: linked.map((e) => ({
          ...e,
          archivedAt: e.archivedAt?.toISOString() ?? null,
        })),
      };
    }
    const [[counts], tags] = await Promise.all([
      confirmedSampleCounts(modelId, db),
      listModelTags(modelId, db),
    ]);
    if (tab === "samples") {
      const eligible = eligibleExperimentPhotos(db).as("eligible");
      const [samples, linked, newlyConfirmed, syncing] = await Promise.all([
        listSampleOverviews(modelId, db),
        db
          .select({ id: experiments.id, name: experiments.name })
          .from(experiments)
          .where(
            and(
              experimentScope,
              inArray(
                experiments.id,
                db.selectDistinct({ id: eligible.experimentId }).from(eligible),
              ),
            ),
          )
          .orderBy(experiments.name),
        reviewedSinceLastRun(modelId, db),
        db.$count(experiments, and(experimentScope, experiments.syncSamples)),
      ]);
      return {
        ...header,
        tab,
        ...counts!,
        currentVersionId: row.runnable,
        tags,
        samples,
        experiments: linked,
        reviewedSinceLastRun: newlyConfirmed,
        syncingExperiments: syncing,
      };
    }
    const [
      versions,
      runs,
      activeExperimentsCount,
      training,
      medianFrameLongEdge,
    ] = await Promise.all([
      listVersionOverviews(modelId, row.model.currentVersionId, db),
      listTrainingRunOverviews({ modelId }, db),
      db.$count(
        experiments,
        and(experimentScope, isNull(experiments.archivedAt)),
      ),
      trainingReadiness(modelId, user, at, db),
      medianTrainingFrame(modelId, db),
    ]);
    return {
      ...header,
      tab,
      medianFrameLongEdge,
      versions,
      tags,
      runs,
      training,
      ...counts!,
      activeExperimentsCount,
    };
  });
}
async function listVersionOverviews(
  modelId: string,
  currentVersionId: string | null,
  db: Executor,
): Promise<VersionOverview[]> {
  const [versions, comparisons] = await Promise.all([
    db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.modelId, modelId))
      .orderBy(desc(modelVersions.createdAt), desc(modelVersions.id)),
    findVersionComparisons(modelId, undefined, db),
  ]);
  return versions.map((version) => ({
    version: toModelVersion(version),
    trainingRunId: version.trainingRecordId,
    current: version.id === currentVersionId,
    comparison: summary(comparisons.get(version.id)),
  }));
}

function summary(
  detail: VersionComparisonImages | undefined,
): VersionComparison | null {
  if (!detail) return null;
  const { images: _images, ...comparison } = detail;
  return comparison;
}
