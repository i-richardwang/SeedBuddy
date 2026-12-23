import { and, eq, inArray, sql } from "drizzle-orm";

import { unansweredClasses } from "../../domain/experiments/cell-reading";
import { unitIsOnBench } from "../../domain/experiments/culture-events";
import { ManualReadingConflictError } from "../../domain/experiments/errors";
import { requiredManualClasses } from "../../domain/experiments/measurement";
import type {
  ManualReading,
  ManualReadingsRequest,
} from "../../domain/experiments/schema";
import type { Tally } from "../../domain/models/classes";
import { ClassInvalidError } from "../../domain/models/errors";
import {
  type Executor,
  inTransaction,
  operationTime,
} from "../infra/db/client";
import { experimentManualReadings } from "../infra/db/schema";
import { requireModel } from "../models/public";
import {
  assertExperimentActive,
  listManualReadings,
  listObservations,
  requireObservation,
  requireUnits,
} from "./records";

// A manual tally answers each required class itself: leaving one out does not mean zero.
function checkTally(
  tally: Tally,
  required: readonly string[],
  modelClasses: readonly string[],
  unitCode: string,
): void {
  const unknown = Object.keys(tally).filter(
    (name) => !modelClasses.includes(name),
  );
  if (unknown.length > 0) {
    throw new ClassInvalidError(
      `The model does not recognize ${unknown.length === 1 ? "class" : "classes"} counted for ${unitCode}: ${unknown.join(", ")}`,
    );
  }
  const unanswered = unansweredClasses(tally, required);
  if (unanswered.length > 0) {
    throw new ManualReadingConflictError(
      `The count for ${unitCode} leaves out ${unanswered.length === 1 ? "a class" : "classes"} this day needs: ${unanswered.join(", ")}`,
    );
  }
}

export async function recordManualReadings(
  value: ManualReadingsRequest,
  db?: Executor,
  recordedBy?: string,
): Promise<ManualReading[]> {
  const {
    experiment: experimentId,
    observation: observationId,
    readings: entries,
  } = value;
  return inTransaction(db, async (db) => {
    const experiment = await assertExperimentActive(experimentId, db);
    const observations = await listObservations(experimentId, db);
    const observation = requireObservation(observations, observationId);
    const model = await requireModel(experiment.modelId, db);
    const units = await requireUnits(
      experimentId,
      entries.map((entry) => entry.unit),
      db,
    );
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    const counted = entries.flatMap((entry) =>
      entry.tally ? [{ unit: byId.get(entry.unit)!, tally: entry.tally }] : [],
    );
    const withdrawn = entries.flatMap((entry) =>
      entry.tally ? [] : [entry.unit],
    );
    const unavailable = counted.filter(
      ({ unit }) => !unitIsOnBench(unit.events, observations, observation),
    );
    if (unavailable.length > 0) {
      throw new ManualReadingConflictError(
        `Counts cannot be entered for units that left the bench before this observation: ${unavailable.map(({ unit }) => unit.code).join(", ")}`,
      );
    }
    const required = requiredManualClasses(experiment.measurement, observation);
    for (const { unit, tally } of counted) {
      checkTally(tally, required, model.classes, unit.code);
    }

    if (withdrawn.length > 0) {
      await db
        .delete(experimentManualReadings)
        .where(
          and(
            eq(experimentManualReadings.experimentId, experimentId),
            eq(experimentManualReadings.observationId, observationId),
            inArray(experimentManualReadings.unitId, withdrawn),
          ),
        );
    }
    if (counted.length > 0) {
      const recordedAt = await operationTime(db);
      await db
        .insert(experimentManualReadings)
        .values(
          counted.map(({ unit, tally }) => ({
            experimentId,
            unitId: unit.id,
            observationId,
            tally,
            recordedAt,
            recordedBy,
          })),
        )
        .onConflictDoUpdate({
          target: [
            experimentManualReadings.experimentId,
            experimentManualReadings.unitId,
            experimentManualReadings.observationId,
          ],
          set: {
            tally: sql`excluded.tally`,
            recordedAt,
            recordedBy: recordedBy ?? null,
          },
        });
    }
    return listManualReadings(experimentId, db, {
      units: "all",
      observation: observationId,
    });
  });
}
