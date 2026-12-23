import { asc, desc, eq, sql } from "drizzle-orm";

import type { ExperimentOverview } from "../../domain/experiments/read-model";
import { pendingImageStats } from "../annotations/public";
import { toExperimentSetup } from "../experiments/public";
import { effectiveExperimentVersion } from "../inference/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experimentObservations,
  experiments,
  experimentTreatments,
  experimentUnits,
  models,
} from "../infra/db/schema";
import { toModel } from "../models/public";

export function listExperimentOverviews(): Promise<ExperimentOverview[]> {
  return snapshot(queryExperimentOverviews);
}

// Table-qualified reference so correlated subqueries bind to the outer `experiments` row.
const outerExperimentId = sql`${experiments}.${sql.identifier(experiments.id.name)}`;

export function experimentChildCount(
  table:
    | typeof experimentTreatments
    | typeof experimentUnits
    | typeof experimentObservations,
) {
  return sql<number>`(select count(*) from ${table} where ${table.experimentId} = ${outerExperimentId})`.mapWith(
    Number,
  );
}

async function queryExperimentOverviews(
  db: Executor,
): Promise<ExperimentOverview[]> {
  const rows = await db
    .select({
      experiment: experiments,
      model: models,
      effectiveVersionId: effectiveExperimentVersion,
      pendingAiImages: db.$count(
        experimentObservationImages,
        sql`${experiments.archivedAt} is null and ${experimentObservationImages.experimentId} = ${outerExperimentId} and ${pendingImageStats(experimentObservationImages.imageId, experiments.modelId).hasPendingAi}`,
      ),
      treatments: experimentChildCount(experimentTreatments),
      units: experimentChildCount(experimentUnits),
      observations: experimentChildCount(experimentObservations),
      lastObservedOn: sql<
        string | null
      >`(select max(${experimentObservations.observedOn})::text from ${experimentObservations} where ${experimentObservations.experimentId} = ${outerExperimentId})`,
    })
    .from(experiments)
    .innerJoin(models, eq(models.id, experiments.modelId))
    .orderBy(
      desc(experiments.createdAt),
      asc(experiments.name),
      asc(experiments.id),
    );
  return rows.map((row) => ({
    ...row,
    model: toModel(row.model),
    experiment: toExperimentSetup(row.experiment),
  }));
}
