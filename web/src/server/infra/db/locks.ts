import { sql } from "drizzle-orm";

import type { Executor } from "./connection";

/**
 * Disjoint int4 class IDs for two-argument PostgreSQL advisory locks, separate from
 * session/upgrade locks (0x73656564 in connection.ts and legacy-results.ts).
 */
export const ADVISORY_LOCK_CLASS = {
  experimentUnits: 0x7666_0001,
  images: 0x7666_0002,
  inference: 0x7666_0003,
  modelWeights: 0x7666_0004,
} as const;

export type AdvisoryLockClass =
  (typeof ADVISORY_LOCK_CLASS)[keyof typeof ADVISORY_LOCK_CLASS];

export async function advisoryXactLock(
  classId: AdvisoryLockClass,
  key: string,
  db: Executor,
): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(${classId}::int4, hashtext(${key}))`,
  );
}

export async function advisoryXactSingletonLock(
  classId: AdvisoryLockClass,
  db: Executor,
): Promise<void> {
  await db.execute(
    sql`select pg_advisory_xact_lock(${classId}::int4, 0::int4)`,
  );
}

/**
 * Admits one transaction at a time to changing, joining or deleting several units that exist, and to
 * saying which dish a photograph shows. An experiment's lock is not enough: making units one dish
 * reaches into other experiments, and two such writes would wait for each other. A new unit needs no
 * lock, since nobody else can name it yet. Taken after every other lock but the rows themselves, and
 * by whoever needs the dishes to stay as they are, such as a run freezing its samples.
 */
export async function lockUnitRows(db: Executor): Promise<void> {
  await advisoryXactSingletonLock(ADVISORY_LOCK_CLASS.experimentUnits, db);
}
