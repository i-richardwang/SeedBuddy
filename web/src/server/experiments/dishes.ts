import { eq, inArray, sql } from "drizzle-orm";

import { type Executor, mapBatches } from "../infra/db/client";
import {
  experimentObservationImages,
  experimentUnits,
} from "../infra/db/schema";
import { atImageUnit } from "./records";

/**
 * Admits one transaction at a time to writing several units. An experiment's lock is not enough:
 * making units one dish reaches into other experiments, and two such writes would wait for each
 * other. Taken after every other lock but the units' own.
 */
export async function lockUnitRows(db: Executor): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext('experiment_units'))`,
  );
}

/** The dishes of the units that hold a photograph, the one to keep first. */
async function dishesHolding(digest: string, db: Executor): Promise<string[]> {
  const rows = await db
    .selectDistinct({ dish: experimentUnits.dishId })
    .from(experimentObservationImages)
    .innerJoin(experimentUnits, atImageUnit())
    .where(eq(experimentObservationImages.imageId, digest))
    .orderBy(experimentUnits.dishId);
  return rows.map(({ dish }) => dish);
}

/**
 * Makes one dish of the units that hold the same photograph, in whichever experiments they are. It
 * only ever joins: a photograph taken off its unit was still taken of that dish. The caller holds
 * the photographs' locks, so nobody else is giving one of them to a unit.
 */
export async function joinDishes(
  digests: readonly string[],
  db: Executor,
): Promise<void> {
  const shared = await mapBatches(digests, (batch) =>
    db
      .select({ digest: experimentObservationImages.imageId })
      .from(experimentObservationImages)
      .innerJoin(experimentUnits, atImageUnit())
      .where(inArray(experimentObservationImages.imageId, batch))
      .groupBy(experimentObservationImages.imageId)
      .having(sql`count(distinct ${experimentUnits.dishId}) > 1`),
  );
  if (!shared.length) return;
  await lockUnitRows(db);
  // One after another, each reads what the last one joined, so a chain of photographs is one dish.
  for (const { digest } of shared) {
    const [kept, ...joined] = await dishesHolding(digest, db);
    if (joined.length)
      await db
        .update(experimentUnits)
        .set({ dishId: kept })
        .where(inArray(experimentUnits.dishId, joined));
  }
}
