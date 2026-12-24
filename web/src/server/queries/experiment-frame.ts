import { and, count, eq, exists, lt, or, sql } from "drizzle-orm";

import type {
  ExperimentDesign,
  ExperimentFrame,
} from "../../domain/experiments/read-model";
import { pendingImageStats } from "../annotations/public";
import {
  atImageObservation,
  atImageUnit,
  atUnitTreatment,
  benchExits,
  countReleases,
  countUnitsByTreatment,
  UNIT_ORDER,
} from "../experiments/public";
import type { Executor } from "../infra/db/client";
import {
  experimentCultureEvents,
  experimentManualReadings,
  experimentObservationImages,
  experimentObservations,
  experiments,
  experimentTreatments,
  experimentUnits,
  manualReadingHeads,
} from "../infra/db/schema";
import { countPhotographs } from "./experiment-records";

export async function experimentFrame(
  design: ExperimentDesign,
  db: Executor,
): Promise<ExperimentFrame> {
  const { experiment, treatments, observations } = design;
  const [
    sizes,
    photographs,
    left,
    [pending],
    recorded,
    manualCoverage,
    releases,
    [setup],
  ] = await Promise.all([
    countUnitsByTreatment(experiment.id, db),
    countPhotographs(experiment.id, db),
    countLeftBefore(experiment.id, db),
    pendingExperimentPhotos(experiment, db).limit(1),
    recordedTreatments(experiment.id, db),
    manualClassCoverage(experiment.id, db),
    countReleases(experiment.id, db),
    db
      .select({ syncSamples: experiments.syncSamples })
      .from(experiments)
      .where(eq(experiments.id, experiment.id)),
  ]);
  const units = [...sizes.values()].reduce((sum, size) => sum + size, 0);
  return {
    experiment: { ...experiment, ...setup! },
    model: design.model,
    defaultVersionId: design.defaultVersionId,
    effectiveVersionId: design.effectiveVersionId,
    pendingAiImages: pending?.total ?? 0,
    firstPendingUnit: pending?.unit ?? null,
    firstPendingObservation: pending?.observation ?? null,
    treatments: treatments.map((treatment) => ({
      ...treatment,
      hasRecords: recorded.has(treatment.id),
      units: sizes.get(treatment.id) ?? 0,
    })),
    observations: observations.map((observation) => {
      const available = units - (left.get(observation.id) ?? 0);
      const taken = photographs.byDay.get(observation.id) ?? 0;
      return {
        ...observation,
        manualCoverage: manualCoverage.get(observation.id) ?? null,
        photographed: taken,
        available,
        vacant: available - taken,
      };
    }),
    hasRecords: observations.some((observation) => observation.hasRecords),
    releases,
    progress: photographs.progress,
  };
}

async function recordedTreatments(experiment: string, db: Executor) {
  const recorded = [
    experimentManualReadings,
    experimentCultureEvents,
    experimentObservationImages,
  ].map((table) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(table)
        .where(
          and(
            eq(table.experimentId, experimentUnits.experimentId),
            eq(table.unitId, experimentUnits.id),
          ),
        ),
    ),
  );
  const rows = await db
    .selectDistinct({ id: experimentUnits.treatmentId })
    .from(experimentUnits)
    .where(and(eq(experimentUnits.experimentId, experiment), or(...recorded)));
  return new Set(rows.map((row) => row.id));
}

async function manualClassCoverage(experiment: string, db: Executor) {
  const manual = manualReadingHeads;
  const rows = await db
    .selectDistinct({
      day: manual.observationId,
      classes: sql<
        string[]
      >`array(select jsonb_object_keys(${manual.tally}) order by 1)`,
    })
    .from(manual)
    .where(eq(manual.experimentId, experiment));
  const coverage = new Map<string, string[]>();
  for (const { day, classes } of rows) {
    const previous = coverage.get(day);
    coverage.set(
      day,
      previous ? previous.filter((name) => classes.includes(name)) : classes,
    );
  }
  return coverage;
}

async function countLeftBefore(
  experimentId: string,
  db: Executor,
): Promise<Map<string, number>> {
  const exits = benchExits(experimentId, db);
  const rows = await db
    .select({ observation: experimentObservations.id, left: count() })
    .from(experimentObservations)
    .innerJoin(exits, lt(exits.leftOn, experimentObservations.observedOn))
    .where(eq(experimentObservations.experimentId, experimentId))
    .groupBy(experimentObservations.id);
  return new Map(rows.map((row) => [row.observation, row.left]));
}

export function pendingExperimentPhotos(
  experiment: ExperimentDesign["experiment"],
  db: Executor,
  currentDigest?: string,
) {
  return db
    .select({
      unit: experimentObservationImages.unitId,
      observation: experimentObservationImages.observationId,
      digest: experimentObservationImages.imageId,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(experimentObservationImages)
    .innerJoin(experimentObservations, atImageObservation())
    .innerJoin(experimentUnits, atImageUnit())
    .innerJoin(experimentTreatments, atUnitTreatment())
    .where(
      and(
        eq(experimentObservationImages.experimentId, experiment.id),
        // An archived experiment reads the result it kept, so nothing in it awaits review.
        experiment.archivedAt === null ? undefined : sql`false`,
        or(
          pendingImageStats(
            experimentObservationImages.imageId,
            experiment.modelId,
          ).hasPendingAi,
          currentDigest
            ? eq(experimentObservationImages.imageId, currentDigest)
            : undefined,
        ),
      ),
    )
    .orderBy(experimentObservations.observedOn, ...UNIT_ORDER);
}
