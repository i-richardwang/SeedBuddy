import { and, eq, isNotNull, isNull, not, or, sql } from "drizzle-orm";

import {
  type VersionPreview,
  versionPreview,
} from "../../domain/experiments/version-preview";
import type { VersionImpact } from "../../domain/models/read-model";
import { atFreshOutcome, hasFreshOutcome } from "../inference/public";
import type { Executor } from "../infra/db/client";
import {
  experimentObservationImages,
  experiments,
  inferenceOutcomes,
} from "../infra/db/schema";
import { hasConfirmedAnnotation } from "../readings/public";
import { experimentDesign } from "./experiment-design";
import { experimentRecords } from "./experiment-records";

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
        id: experiments.id,
        name: experiments.name,
        unconfirmedPhotos: photographs(),
        readPhotos: photographs(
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
      following.map(async (experiment) => ({
        ...experiment,
        // Without a photograph the version has read, there is nothing to work out.
        preview: experiment.readPhotos
          ? await previewOf(experiment.id, version, db)
          : null,
      })),
    ),
    unaffectedExperimentsCount,
  };
}

async function previewOf(
  experiment: string,
  { id, classes }: Candidate,
  db: Executor,
): Promise<VersionPreview> {
  const [design, read] = await Promise.all([
    experimentDesign(experiment, db),
    db
      .select({
        image: experimentObservationImages.id,
        tally: inferenceOutcomes.tally,
      })
      .from(experimentObservationImages)
      .innerJoin(
        inferenceOutcomes,
        atFreshOutcome(
          inferenceOutcomes,
          experimentObservationImages.imageId,
          sql`${id}::text`,
        ),
      )
      .where(eq(experimentObservationImages.experimentId, experiment)),
  ]);
  return versionPreview(await experimentRecords(design!, db), {
    classes,
    tallies: new Map(read.map(({ image, tally }) => [image, tally])),
  });
}
