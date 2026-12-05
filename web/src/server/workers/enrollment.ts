import { randomBytes } from "node:crypto";

import { and, asc, eq, type SQL } from "drizzle-orm";

import {
  WorkerNameTakenError,
  WorkerNotFoundError,
} from "../../domain/workers/errors";
import type {
  EnrolledWorker,
  WorkerOwnership,
} from "../../domain/workers/schema";
import {
  database,
  type Executor,
  operationTime,
  transaction,
} from "../infra/db/client";
import { refusingUnique } from "../infra/db/errors";
import { users, workers } from "../infra/db/schema";
import { contentDigest } from "../infra/digest";

const TOKEN_PREFIX = "vfw_";

async function enroll(
  db: Executor,
  workerId: string,
  owner: string | null,
): Promise<EnrolledWorker> {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const at = await operationTime(db);
  await refusingUnique(
    "workers_pkey",
    () =>
      new WorkerNameTakenError(
        `A worker named ${workerId} is already enrolled`,
      ),
    () =>
      db.insert(workers).values({
        id: workerId,
        tokenHash: contentDigest(token),
        enrolledAt: at,
        ownerId: owner,
      }),
  );
  return { workerId, token };
}

export async function enrollWorker(
  workerId: string,
  owner: string | null,
): Promise<EnrolledWorker> {
  return enroll(await database(), workerId, owner);
}

/** Re-enrolls a user's personal worker under the same name, revoking its previous token and session. */
export async function reenrollPersonalWorker(
  user: string,
  workerId: string,
): Promise<EnrolledWorker> {
  return transaction(async (db) => {
    await db
      .delete(workers)
      .where(and(eq(workers.id, workerId), eq(workers.ownerId, user)));
    return enroll(db, workerId, user);
  });
}

async function remove(workerId: string, condition?: SQL): Promise<void> {
  const [removed] = await (
    await database()
  )
    .delete(workers)
    .where(and(eq(workers.id, workerId), condition))
    .returning({ id: workers.id });
  if (!removed) throw new WorkerNotFoundError(`No worker named ${workerId}`);
}

/** Revokes token and ends session so active leases expire and pending writes are fenced; local training recovery stays bound until restarted. */
export async function removeWorker(workerId: string): Promise<void> {
  await remove(workerId);
}

export async function removePersonalWorker(
  user: string,
  workerId: string,
): Promise<void> {
  await remove(workerId, eq(workers.ownerId, user));
}

export async function ownsPersonalWorker(
  user: string,
  workerId: string | null,
) {
  if (!workerId) return false;
  const db = await database();
  return (
    (await db.$count(
      workers,
      and(eq(workers.id, workerId), eq(workers.ownerId, user)),
    )) > 0
  );
}

export async function authenticateWorker(
  token: string,
): Promise<{ workerId: string; suspended: boolean } | null> {
  if (!token.startsWith(TOKEN_PREFIX)) return null;
  const [worker] = await (
    await database()
  )
    .select({ workerId: workers.id, ownerBanned: users.banned })
    .from(workers)
    .leftJoin(users, eq(users.id, workers.ownerId))
    .where(eq(workers.tokenHash, contentDigest(token)));
  return worker
    ? { workerId: worker.workerId, suspended: worker.ownerBanned === true }
    : null;
}

export function listEnrolledWorkers(db: Executor): Promise<WorkerOwnership[]> {
  return db
    .select({
      workerId: workers.id,
      owner: { id: users.id, name: users.name },
    })
    .from(workers)
    .leftJoin(users, eq(users.id, workers.ownerId))
    .orderBy(asc(workers.enrolledAt), asc(workers.id));
}
