import { eq } from "drizzle-orm";

import type { ExperimentDesign } from "../../domain/experiments/read-model";
import { effectiveExperimentVersion } from "../inference/public";
import type { Executor } from "../infra/db/client";
import { experiments, models } from "../infra/db/schema";
import { toModel } from "../models/public";
import { listObservations, listTreatments, toExperiment } from "./records";

export async function experimentDesign(
  experimentId: string,
  db: Executor,
): Promise<ExperimentDesign | null> {
  const [row] = await db
    .select({
      experiment: experiments,
      model: models,
      effectiveVersionId: effectiveExperimentVersion,
    })
    .from(experiments)
    .innerJoin(models, eq(models.id, experiments.modelId))
    .where(eq(experiments.id, experimentId));
  if (!row) return null;
  const [treatments, observations] = await Promise.all([
    listTreatments(experimentId, db),
    listObservations(experimentId, db),
  ]);
  const experiment = toExperiment(row.experiment);
  const { numeratorClasses } = experiment.measurement;
  return {
    experiment,
    model: toModel(row.model),
    defaultVersionId: row.model.currentVersionId,
    effectiveVersionId: row.effectiveVersionId,
    treatments,
    observations: observations.map((day) => ({ ...day, numeratorClasses })),
  };
}
