import { and, desc, eq, gt, lt, or, type SQLWrapper, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { WorkerSessionConflictError } from "../../domain/workers/errors";
import {
  type Worker,
  type WorkerHeartbeat,
  type WorkerIdentity,
  workerSchema,
} from "../../domain/workers/schema";
import { type Executor, operationTime, transaction } from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";

function toWorker(row: typeof workerSessions.$inferSelect): Worker {
  return workerSchema.parse({
    workerId: row.workerId,
    sessionId: row.sessionId,
    startedAt: row.startedAt.toISOString(),
    runtime: row.runtime,
    hardware: row.hardware,
    lastSeenAt: row.lastSeenAt.toISOString(),
  });
}

/** Records heartbeat; one active session per worker—newer sessions supersede older ones and fence their heartbeats. */
export async function recordWorkerHeartbeat(
  heartbeat: WorkerHeartbeat,
  suppliedAt?: Date,
): Promise<Worker> {
  return transaction(async (db) => {
    const at = await operationTime(db, suppliedAt);
    const worker = workerSchema.parse({
      ...heartbeat,
      lastSeenAt: at.toISOString(),
    });
    const row = {
      sessionId: worker.sessionId,
      startedAt: new Date(worker.startedAt),
      runtime: worker.runtime,
      hardware: worker.hardware,
      lastSeenAt: at,
    };
    const [stored] = await db
      .insert(workerSessions)
      .values({ workerId: worker.workerId, ...row })
      .onConflictDoUpdate({
        target: workerSessions.workerId,
        set: row,
        setWhere: or(
          eq(workerSessions.sessionId, worker.sessionId),
          lt(workerSessions.startedAt, new Date(worker.startedAt)),
        ),
      })
      .returning();
    if (!stored) {
      throw new WorkerSessionConflictError(
        `Worker ${worker.workerId} has a newer active session`,
      );
    }
    return toWorker(stored);
  });
}

function sessionRow(identity: WorkerIdentity, db: Executor) {
  return db
    .select()
    .from(workerSessions)
    .where(
      and(
        eq(workerSessions.workerId, identity.workerId),
        eq(workerSessions.sessionId, identity.sessionId),
      ),
    );
}

function sessionOf(
  identity: WorkerIdentity,
  row: typeof workerSessions.$inferSelect | undefined,
): Worker {
  if (!row) {
    throw new WorkerSessionConflictError(
      `Worker ${identity.workerId} must heartbeat as ${identity.sessionId} before owning work`,
    );
  }
  return toWorker(row);
}

export async function currentWorkerSession(
  identity: WorkerIdentity,
  db: Executor,
): Promise<Worker> {
  const [row] = await sessionRow(identity, db);
  return sessionOf(identity, row);
}

/** Locks the current session row to serialize task claims per worker. */
export async function lockWorkerSession(
  identity: WorkerIdentity,
  db: Executor,
): Promise<Worker> {
  const [row] = await sessionRow(identity, db).for("update");
  return sessionOf(identity, row);
}

interface SessionRef {
  workerId: string | SQLWrapper;
  sessionId: string | SQLWrapper;
}

/** Fencing predicate: true only while this session remains active in worker_sessions. */
function sessionIsCurrent(session: SessionRef) {
  return sql`exists (
    select 1 from ${workerSessions}
    where ${workerSessions.workerId} = ${session.workerId}
      and ${workerSessions.sessionId} = ${session.sessionId}
  )`;
}

/** True while lease is unexpired and its session is still current. */
export function leaseIsHeld(
  lease: SessionRef & { leaseExpiresAt: AnyPgColumn },
  at: Date,
) {
  return sql<boolean>`(${gt(lease.leaseExpiresAt, at)} and ${sessionIsCurrent(lease)})`;
}

export async function listWorkers(db: Executor): Promise<Worker[]> {
  const rows = await db
    .select()
    .from(workerSessions)
    .orderBy(desc(workerSessions.lastSeenAt));
  return rows.map(toWorker);
}
