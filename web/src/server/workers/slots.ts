import {
  and,
  eq,
  gt,
  isNull,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { WorkerSessionConflictError } from "../../domain/workers/errors";
import type { ActiveWork, WorkerIdentity } from "../../domain/workers/schema";
import type { Executor } from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";

/**
 * A worker does one thing at a time, and its session's slot names it. The slot alone decides who
 * holds a task or run: `inference` and `training` claim it when work starts, release it when the
 * work ends, and never read each other's tables. Claiming and releasing both change the session
 * row, so callers lock it first (see `lockWorker`).
 */
interface SlotHolder {
  workerId: string | SQLWrapper;
  sessionId: string | SQLWrapper;
}

function slotOf(
  session: SlotHolder & { slot: SQLWrapper },
  holder: SlotHolder,
  work: ActiveWork | SQL,
) {
  const document = "kind" in work ? sql`${JSON.stringify(work)}::jsonb` : work;
  return and(
    sql`${session.workerId} = ${holder.workerId}`,
    sql`${session.sessionId} = ${holder.sessionId}`,
    sql`${session.slot} = ${document}`,
  );
}

/**
 * True while a live session holds this work. `work` is a document, or SQL building one from the
 * columns of the row being tested.
 */
export function slotIsHeld(
  holder: SlotHolder,
  work: ActiveWork | SQL,
  at: Date,
) {
  const session = alias(workerSessions, "holding_session");
  const held = sql`exists (
    select 1 from ${workerSessions} as ${session}
    where ${and(slotOf(session, holder, work), gt(session.leaseExpiresAt, at))}
  )`;
  // Nested, because Drizzle drops the table from columns placed directly in a selected expression.
  return sql<boolean>`(${held})`;
}

/** Fills the empty slot of a live session. */
export async function claimSlot(
  owner: WorkerIdentity,
  work: ActiveWork,
  at: Date,
  db: Executor,
): Promise<void> {
  const claimed = await db
    .update(workerSessions)
    .set({ slot: work })
    .where(
      and(
        eq(workerSessions.workerId, owner.workerId),
        eq(workerSessions.sessionId, owner.sessionId),
        isNull(workerSessions.slot),
        gt(workerSessions.leaseExpiresAt, at),
      ),
    )
    .returning({ workerId: workerSessions.workerId });
  if (claimed.length === 0)
    throw new WorkerSessionConflictError(
      `Worker ${owner.workerId} must heartbeat before claiming work`,
    );
}

/** Empties the slot if it still holds this work; a session that moved on keeps its own. */
export async function releaseSlot(
  owner: WorkerIdentity,
  work: ActiveWork,
  db: Executor,
): Promise<void> {
  await db
    .update(workerSessions)
    .set({ slot: null })
    .where(slotOf(workerSessions, owner, work));
}
