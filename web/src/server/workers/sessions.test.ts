import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { WorkerSessionConflictError } from "../../domain/workers/errors";
import {
  WORKER_ONLINE_SECONDS,
  WORKER_SESSION_LEASE_SECONDS,
  WORKER_STALE_SECONDS,
  workerPresence,
} from "../../domain/workers/presence";
import type { ActiveWork } from "../../domain/workers/schema";
import { database } from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";
import { recordTestHeartbeat, testHeartbeat } from "../testing/workers";
import { lockWorkerSession } from "./sessions";
import { claimSlot, releaseSlot, slotIsHeld } from "./slots";

function later(from: Date, seconds: number): Date {
  return new Date(from.getTime() + seconds * 1000);
}

test("presence follows the age of the last heartbeat", async () => {
  const seen = new Date("2026-01-01T00:10:00.000Z");
  const worker = await recordTestHeartbeat(
    testHeartbeat("presence-worker"),
    seen,
  );
  expect(worker.lastSeenAt).toBe(seen.toISOString());
  const presence = (seconds: number) =>
    workerPresence(worker.lastSeenAt, later(seen, seconds));
  expect(presence(WORKER_ONLINE_SECONDS)).toBe("online");
  expect(presence(WORKER_ONLINE_SECONDS + 1)).toBe("stale");
  expect(presence(WORKER_STALE_SECONDS + 1)).toBe("offline");
});

test("an older session cannot replace a newer process with the same worker id", async () => {
  const heartbeat = {
    ...testHeartbeat("restarted-worker"),
    startedAt: "2026-01-01T00:00:00+00:00",
  };
  const newer = {
    ...heartbeat,
    sessionId: "newer-session",
    startedAt: "2026-01-02T00:00:00+00:00",
  };
  await recordTestHeartbeat(newer);
  await expect(recordTestHeartbeat(heartbeat)).rejects.toBeInstanceOf(
    WorkerSessionConflictError,
  );
  await expect(
    lockWorkerSession(heartbeat, await database()),
  ).rejects.toBeInstanceOf(WorkerSessionConflictError);
  expect((await lockWorkerSession(newer, await database())).sessionId).toBe(
    "newer-session",
  );
});

const INFERENCE: ActiveWork = {
  kind: "inference",
  versionId: "version",
  digest: "a".repeat(64),
  attempt: 1,
};
const TRAINING: ActiveWork = { kind: "training", runId: "run", attempt: 1 };

test("a session holds one piece of work until it releases it", async () => {
  const at = new Date("2026-01-01T00:00:00.000Z");
  const db = await database();
  const heartbeat = testHeartbeat("slot-worker");
  const beat = async (activeWork?: ActiveWork) =>
    (await recordTestHeartbeat({ ...heartbeat, activeWork }, at))
      .activeWorkHeld;
  expect(await beat()).toBeNull();
  expect(await beat(TRAINING)).toBe(false);

  await claimSlot(heartbeat, TRAINING, at, db);
  for (const work of [TRAINING, INFERENCE])
    await expect(claimSlot(heartbeat, work, at, db)).rejects.toBeInstanceOf(
      WorkerSessionConflictError,
    );
  expect(await beat()).toBeNull();
  expect(await beat(TRAINING)).toBe(true);
  expect(await beat({ ...TRAINING, attempt: 2 })).toBe(false);
  expect(await beat(INFERENCE)).toBe(false);

  // A late release of other work leaves the slot alone.
  await releaseSlot(heartbeat, INFERENCE, db);
  expect(await beat(TRAINING)).toBe(true);
  await releaseSlot(heartbeat, TRAINING, db);
  expect(await beat(TRAINING)).toBe(false);
  await claimSlot(heartbeat, INFERENCE, at, db);
  expect(await beat(INFERENCE)).toBe(true);
});

test("a slot held by one session does not count for another worker", async () => {
  const at = new Date("2026-01-01T00:00:00.000Z");
  const db = await database();
  const owner = testHeartbeat("slot-owner");
  const other = testHeartbeat("slot-other");
  await recordTestHeartbeat(owner, at);
  await recordTestHeartbeat(other, at);
  await claimSlot(owner, TRAINING, at, db);
  const [row] = await db
    .select({ held: slotIsHeld(workerSessions, TRAINING, at) })
    .from(workerSessions)
    .where(eq(workerSessions.workerId, other.workerId));
  expect(row?.held).toBe(false);
  await releaseSlot(owner, TRAINING, db);
});

test("a lapsed or replaced session never gets its work back", async () => {
  const at = new Date("2026-01-01T00:00:00.000Z");
  const db = await database();
  for (const [name, next, session] of [
    ["lapsed", WORKER_SESSION_LEASE_SECONDS, undefined],
    ["replaced", 1, "newer-session"],
  ] as const) {
    const heartbeat = testHeartbeat(`slot-${name}`);
    const held = async (seconds: number) => {
      const [row] = await db
        .select({
          held: slotIsHeld(workerSessions, TRAINING, later(at, seconds)),
        })
        .from(workerSessions)
        .where(eq(workerSessions.workerId, heartbeat.workerId));
      return row?.held;
    };
    await recordTestHeartbeat(heartbeat, at);
    await claimSlot(heartbeat, TRAINING, at, db);
    expect(await held(WORKER_SESSION_LEASE_SECONDS - 1)).toBe(true);
    expect(await held(WORKER_SESSION_LEASE_SECONDS)).toBe(false);
    const returned = await recordTestHeartbeat(
      {
        ...heartbeat,
        activeWork: TRAINING,
        ...(session && {
          sessionId: session,
          startedAt: "2026-08-28T00:00:00.000Z",
        }),
      },
      later(at, next),
    );
    expect(returned.activeWorkHeld).toBe(false);
    expect(await held(next)).toBe(false);
    await claimSlot(returned, INFERENCE, later(at, next), db);
  }
});
