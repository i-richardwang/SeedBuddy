import { and, desc, eq, lt } from "drizzle-orm";

import type { PhotoSlot } from "../../domain/experiments/read-model";
import type { ExperimentRef } from "../../domain/experiments/schema";
import {
  atImageObservation,
  atObservation,
  atUnitTreatment,
  benchExits,
  readExperimentRecord,
  recordsIn,
  UNIT_ORDER,
} from "../experiments/public";
import { type Executor, snapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  experimentObservations,
  experimentTreatments,
  experimentUnits,
} from "../infra/db/schema";

/** Without an observation, the slots of one still to be recorded: empty, after every photograph taken. */
export function photoSlotsDetail(
  ref: ExperimentRef & { observation?: string },
): Promise<PhotoSlot[] | null> {
  const { experiment, observation } = ref;
  return snapshot(async (db) => {
    if (!(await readExperimentRecord(experiment, db))) return null;
    if (observation === undefined) return listSlots(experiment, null, db);
    const [day] = await db
      .select({
        id: experimentObservations.id,
        observedOn: experimentObservations.observedOn,
      })
      .from(experimentObservations)
      .where(atObservation(experiment, observation));
    return day ? listSlots(experiment, day, db) : null;
  });
}

async function listSlots(
  experimentId: string,
  day: { id: string; observedOn: string } | null,
  db: Executor,
): Promise<PhotoSlot[]> {
  const exits = benchExits(experimentId, db);
  const [units, photos, earlier] = await Promise.all([
    db
      .select({
        id: experimentUnits.id,
        code: experimentUnits.code,
        treatment: experimentUnits.treatmentId,
        leftOn: exits.leftOn,
      })
      .from(experimentUnits)
      .innerJoin(experimentTreatments, atUnitTreatment())
      .leftJoin(exits, eq(exits.unit, experimentUnits.id))
      .where(eq(experimentUnits.experimentId, experimentId))
      .orderBy(...UNIT_ORDER),
    day
      ? db
          .select({
            unit: experimentObservationImages.unitId,
            digest: experimentObservationImages.imageId,
          })
          .from(experimentObservationImages)
          .where(
            recordsIn(experimentObservationImages, experimentId, {
              units: "all",
              observation: day.id,
            }),
          )
      : [],
    db
      .selectDistinctOn([experimentObservationImages.unitId], {
        unit: experimentObservationImages.unitId,
        digest: experimentObservationImages.imageId,
        observedOn: experimentObservations.observedOn,
      })
      .from(experimentObservationImages)
      .innerJoin(experimentObservations, atImageObservation())
      .where(
        and(
          eq(experimentObservationImages.experimentId, experimentId),
          day
            ? lt(experimentObservations.observedOn, day.observedOn)
            : undefined,
        ),
      )
      .orderBy(
        experimentObservationImages.unitId,
        desc(experimentObservations.observedOn),
      ),
  ]);
  const taken = new Map(photos.map(({ unit, digest }) => [unit, digest]));
  const previous = new Map(
    earlier.map(({ unit, ...photograph }) => [unit, photograph]),
  );
  return units.map((unit) => ({
    ...unit,
    photo: taken.get(unit.id) ?? null,
    previous: previous.get(unit.id) ?? null,
  }));
}
