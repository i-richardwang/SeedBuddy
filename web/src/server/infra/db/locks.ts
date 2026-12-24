import { sql } from "drizzle-orm";

import type { Executor } from "./connection";

/**
 * Admits one transaction at a time to changing, joining or deleting several units that exist, and to
 * saying which dish a photograph shows. An experiment's lock is not enough: making units one dish
 * reaches into other experiments, and two such writes would wait for each other. A new unit needs no
 * lock, since nobody else can name it yet. Taken after every other lock but the rows themselves, and
 * by whoever needs the dishes to stay as they are, such as a run freezing its samples.
 */
export async function lockUnitRows(db: Executor): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtext('experiment_units'))`,
  );
}
