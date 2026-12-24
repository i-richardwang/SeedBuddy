import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { ObservationConflictError } from "../../domain/experiments/errors";
import type {
  Experiment,
  ExperimentObservation,
  ObservationRef,
  ObservationRequest,
  ObservationUpdate,
} from "../../domain/experiments/schema";
import { corpusSyncChanged } from "../infra/corpus-sync";
import {
  type Executor,
  inTransaction,
  operationTime,
  single,
} from "../infra/db/client";
import { lockUnitRows } from "../infra/db/locks";
import { experimentObservations, experimentUnits } from "../infra/db/schema";
import { assertRecordsEndOffBench } from "./culture-events";
import {
  assertExperimentActive,
  atObservation,
  benchExits,
  listObservations,
  listUnits,
  requireObservation,
} from "./records";

function rejectBeforeInoculation(
  experiment: Experiment,
  observedOn: string,
): void {
  if (observedOn < experiment.inoculatedOn) {
    throw new ObservationConflictError(
      `An observation cannot precede inoculation on ${experiment.inoculatedOn}`,
    );
  }
}

async function rejectSameDay(
  experimentId: string,
  observedOn: string,
  exceptObservationId: string | null,
  db: Executor,
): Promise<void> {
  const rows = await db
    .select({ id: experimentObservations.id })
    .from(experimentObservations)
    .where(
      and(
        eq(experimentObservations.experimentId, experimentId),
        eq(experimentObservations.observedOn, observedOn),
      ),
    );
  if (rows.some((row) => row.id !== exceptObservationId)) {
    throw new ObservationConflictError(
      `The experiment already has an observation on ${observedOn}`,
    );
  }
}

export async function createObservation(
  value: ObservationRequest,
  db?: Executor,
): Promise<ExperimentObservation> {
  const { experiment: experimentId, observedOn, note } = value;
  return inTransaction(db, async (db) => {
    const experiment = await assertExperimentActive(experimentId, db);
    rejectBeforeInoculation(experiment, observedOn);
    await rejectSameDay(experimentId, observedOn, null, db);
    const row = single(
      await db
        .insert(experimentObservations)
        .values({
          experimentId,
          id: randomUUID(),
          inoculatedOn: experiment.inoculatedOn,
          observedOn,
          note,
          createdAt: await operationTime(db),
        })
        .returning(),
      "experimentObservations",
    );
    return requireObservation(await listObservations(experimentId, db), row.id);
  });
}

export async function updateObservation(
  value: ObservationUpdate,
  db?: Executor,
): Promise<ExperimentObservation> {
  const {
    experiment: experimentId,
    observation: observationId,
    observedOn,
    note,
  } = value;
  return inTransaction(db, async (db) => {
    const experiment = await assertExperimentActive(experimentId, db);
    const previous = requireObservation(
      await listObservations(experimentId, db),
      observationId,
    );
    rejectBeforeInoculation(experiment, observedOn);
    await rejectSameDay(experimentId, observedOn, observationId, db);
    const row = single(
      await db
        .update(experimentObservations)
        .set({ observedOn, note })
        .where(atObservation(experimentId, observationId))
        .returning(),
      "experimentObservations",
    );
    const observations = await listObservations(experimentId, db);
    if (previous.observedOn !== observedOn) {
      const exits = benchExits(experimentId, db);
      const left = await db.select({ unit: exits.unit }).from(exits);
      await assertRecordsEndOffBench(
        experimentId,
        await listUnits(experimentId, db, {
          units: left.map((row) => row.unit),
        }),
        observations,
        db,
      );
      // The day decides which culture events exclude its photographs.
      corpusSyncChanged(db);
    }
    return requireObservation(observations, row.id);
  });
}

export async function deleteObservation(
  value: ObservationRef,
  db?: Executor,
): Promise<void> {
  const { experiment: experimentId, observation: observationId } = value;
  await inTransaction(db, async (db) => {
    await assertExperimentActive(experimentId, db);
    const observation = requireObservation(
      await listObservations(experimentId, db),
      observationId,
    );
    if (observation.hasRecords) {
      throw new ObservationConflictError(
        "An observation with images, counts or culture events cannot be deleted",
      );
    }
    await lockUnitRows(db);
    await db
      .update(experimentUnits)
      .set({ baselineObservationId: null })
      .where(
        and(
          eq(experimentUnits.experimentId, experimentId),
          eq(experimentUnits.baselineObservationId, observationId),
        ),
      );
    await db
      .delete(experimentObservations)
      .where(atObservation(experimentId, observationId));
  });
}
