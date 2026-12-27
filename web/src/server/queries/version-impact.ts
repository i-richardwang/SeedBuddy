import { and, eq, isNotNull, isNull, not, or, sql } from "drizzle-orm";

import {
  missingClasses,
  type VersionImpact,
  type VersionPreview,
  versionPreview,
} from "../../domain/experiments/version-preview";
import { ModelVersionNotFoundError } from "../../domain/models/errors";
import { toExperiment } from "../experiments/public";
import { hasFreshOutcome, versionCanInfer } from "../inference/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  modelVersions,
} from "../infra/db/schema";
import { hasConfirmedAnnotation } from "../readings/public";
import { readResult } from "./read-result";

interface Candidate {
  id: string;
  classes: string[];
}

const unconfirmed = not(
  hasConfirmedAnnotation(
    experimentObservationImages.imageId,
    experiments.modelId,
  ),
);

/** What making `version` its model's default changes in the experiments that follow the default. */
export async function versionImpact(
  modelId: string,
  version: Candidate,
  db: Executor,
): Promise<VersionImpact> {
  const photographs = (condition?: ReturnType<typeof hasFreshOutcome>) =>
    db.$count(
      experimentObservationImages,
      and(
        eq(experimentObservationImages.experimentId, experiments.id),
        unconfirmed,
        condition,
      ),
    );
  const [following, unaffectedExperimentsCount] = await Promise.all([
    db
      .select({
        experiment: experiments,
        total: photographs(),
        previewed: photographs(
          hasFreshOutcome(
            experimentObservationImages.imageId,
            sql`${version.id}::text`,
          ),
        ),
      })
      .from(experiments)
      .where(
        and(
          eq(experiments.modelId, modelId),
          isNull(experiments.pinnedVersionId),
          isNull(experiments.archivedAt),
        ),
      )
      .orderBy(experiments.name),
    db.$count(
      experiments,
      and(
        eq(experiments.modelId, modelId),
        or(
          isNotNull(experiments.pinnedVersionId),
          isNotNull(experiments.archivedAt),
        ),
      ),
    ),
  ]);
  return {
    followingExperiments: await Promise.all(
      following.map(async ({ experiment: row, previewed, total }) => {
        const { id, name, measurement } = toExperiment(row);
        return {
          id,
          name,
          coverage: { previewed, total },
          missingClasses: missingClasses(measurement, version.classes),
          // Without a photograph the version has read, there is nothing to work out.
          preview: previewed ? await previewOf(id, version.id, db) : null,
        };
      }),
    ),
    unaffectedExperimentsCount,
  };
}

async function previewOf(
  experiment: string,
  candidateVersionId: string,
  db: Executor,
): Promise<VersionPreview> {
  const [current, candidate] = await Promise.all([
    readResult(experiment, "live", db),
    readResult(experiment, { candidateVersionId }, db),
  ]);
  return versionPreview(current!.result, candidate!.result);
}

export function versionImpactDetail(
  modelId: string,
  versionId: string,
): Promise<VersionImpact> {
  return snapshot(async (db) => {
    const [version] = await db
      .select({ id: modelVersions.id, classes: modelVersions.classes })
      .from(modelVersions)
      .where(
        and(
          eq(modelVersions.modelId, modelId),
          eq(modelVersions.id, versionId),
          versionCanInfer(),
        ),
      );
    if (!version)
      throw new ModelVersionNotFoundError(
        `Unknown version for ${modelId}: ${versionId}`,
      );
    return versionImpact(modelId, version, db);
  });
}
