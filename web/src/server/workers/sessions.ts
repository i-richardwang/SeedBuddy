import { desc, eq } from "drizzle-orm";

import { WorkerSessionConflictError } from "../../domain/workers/errors";
import { WORKER_SESSION_LEASE_SECONDS } from "../../domain/workers/presence";
import {
  type ActiveWork,
  type Worker,
  type WorkerHeartbeat,
  type WorkerHeartbeatReceipt,
  type WorkerIdentity,
  workerHeartbeatReceiptSchema,
  workerSchema,
} from "../../domain/workers/schema";
import { canonicalJson } from "../../lib/json/canonical";
import {
  type Executor,
  operationTime,
  single,
  transaction,
} from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";

type SessionRow = typeof workerSessions.$inferSelect;

export type LockedWorkerSession = Worker & { slot: ActiveWork | null };

function toWorker(row: SessionRow): Worker {
  return workerSchema.parse({
    workerId: row.workerId,
    sessionId: row.sessionId,
    startedAt: row.startedAt.toISOString(),
    runtime: row.runtime,
    hardware: row.hardware,
    lastSeenAt: row.lastSeenAt.toISOString(),
  });
}

async function lockSessionRow(
  workerId: string,
  db: Executor,
): Promise<SessionRow | null> {
  const [row] = await db
    .select()
    .from(workerSessions)
    .where(eq(workerSessions.workerId, workerId))
    .for("update");
  return row ?? null;
}

const NEVER = new Date(0);

/**
 * Renews the session's lease and says whether it still holds the work it names. A newer session
 * supersedes an older one and fences its heartbeats. The slot survives only an unbroken session:
 * a takeover or a lapsed lease empties it, so work once lost is never held again.
 */
export async function recordWorkerHeartbeat(
  heartbeat: WorkerHeartbeat,
  suppliedAt?: Date,
): Promise<WorkerHeartbeatReceipt> {
  const { workerId, sessionId, runtime, hardware } = heartbeat;
  const process = {
    sessionId,
    startedAt: new Date(heartbeat.startedAt),
    runtime,
    hardware,
  };
  return transaction(async (db) => {
    // A first heartbeat has no row to lock, so it adds one whose lease has yet to start.
    await db
      .insert(workerSessions)
      .values({
        workerId,
        ...process,
        lastSeenAt: NEVER,
        leaseExpiresAt: NEVER,
      })
      .onConflictDoNothing();
    const current = await lockSessionRow(workerId, db);
    if (!current) throw new Error(`Worker ${workerId} was just removed`);
    // Sampled under the lock: a heartbeat that waited past the lease must see that it lapsed, and
    // one that waited behind another must not shorten its lease.
    const at = await operationTime(db, suppliedAt);
    const renews = current.sessionId === sessionId;
    if (!renews && current.startedAt >= process.startedAt)
      throw new WorkerSessionConflictError(
        `Worker ${workerId} has a newer active session`,
      );
    const stored = single(
      await db
        .update(workerSessions)
        .set({
          ...process,
          lastSeenAt: at,
          leaseExpiresAt: new Date(
            at.getTime() + WORKER_SESSION_LEASE_SECONDS * 1000,
          ),
          slot: renews && current.leaseExpiresAt > at ? current.slot : null,
        })
        .where(eq(workerSessions.workerId, workerId))
        .returning(),
      "worker_sessions",
    );
    return workerHeartbeatReceiptSchema.parse({
      ...toWorker(stored),
      leaseExpiresAt: stored.leaseExpiresAt.toISOString(),
      serverTime: at.toISOString(),
      activeWorkHeld: heartbeat.activeWork
        ? canonicalJson(stored.slot) === canonicalJson(heartbeat.activeWork)
        : null,
    });
  });
}

/**
 * Locks a worker's session, or returns null when it has none. Lock order: a transaction that
 * locks a worker session and a task or run takes the session first, and only one session.
 */
export async function lockWorker(
  workerId: string,
  db: Executor,
): Promise<LockedWorkerSession | null> {
  const row = await lockSessionRow(workerId, db);
  return row ? { ...toWorker(row), slot: row.slot } : null;
}

/** Locks the worker's session and refuses any session but the current one. */
export async function lockWorkerSession(
  identity: WorkerIdentity,
  db: Executor,
): Promise<LockedWorkerSession> {
  const session = await lockWorker(identity.workerId, db);
  if (session?.sessionId !== identity.sessionId) {
    throw new WorkerSessionConflictError(
      `Worker ${identity.workerId} must heartbeat as ${identity.sessionId} before owning work`,
    );
  }
  return session;
}

export async function listWorkers(db: Executor): Promise<Worker[]> {
  const rows = await db
    .select()
    .from(workerSessions)
    .orderBy(desc(workerSessions.lastSeenAt));
  return rows.map(toWorker);
}
