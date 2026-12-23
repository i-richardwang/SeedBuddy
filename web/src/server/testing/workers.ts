import type { RuntimeDescriptor } from "../../domain/inference/schema";
import type {
  Worker,
  WorkerHardware,
  WorkerHeartbeat,
  WorkerHeartbeatReceipt,
  WorkerIdentity,
} from "../../domain/workers/schema";
import { database, operationTime } from "../infra/db/client";
import { workers } from "../infra/db/schema";
import { recordWorkerHeartbeat } from "../workers/sessions";

export const TEST_RUNTIME: RuntimeDescriptor = {
  fingerprint: "b".repeat(64),
};

export const ULTRALYTICS_RUNTIME: RuntimeDescriptor = {
  fingerprint: "e".repeat(64),
};

export const TEST_HARDWARE: WorkerHardware = {
  accelerator: "cuda",
  deviceName: "NVIDIA GeForce RTX 4090",
  memoryBytes: 24 * 1024 ** 3,
  precision: "bf16",
};

export function testHeartbeat(
  workerId: string,
  hardware: WorkerHardware = TEST_HARDWARE,
): WorkerHeartbeat {
  return {
    workerId,
    sessionId: `session-${workerId}`,
    startedAt: "2026-08-27T00:00:00.000Z",
    runtime: TEST_RUNTIME,
    hardware,
  };
}

export async function recordTestHeartbeat(
  heartbeat: WorkerHeartbeat,
  at?: Date,
): Promise<WorkerHeartbeatReceipt> {
  const db = await database();
  await db
    .insert(workers)
    .values({
      id: heartbeat.workerId,
      tokenHash: `test-${heartbeat.workerId}`,
      enrolledAt: await operationTime(db, at),
    })
    .onConflictDoNothing();
  return recordWorkerHeartbeat(heartbeat, at);
}

export function trainingHeartbeat(
  identity: WorkerIdentity,
  startedAt: Date,
  hardware: WorkerHardware = TEST_HARDWARE,
): WorkerHeartbeat {
  return {
    workerId: identity.workerId,
    sessionId: identity.sessionId,
    startedAt: startedAt.toISOString(),
    runtime: ULTRALYTICS_RUNTIME,
    hardware,
  };
}

export const ultralyticsWorker: Worker = {
  ...trainingHeartbeat(
    { workerId: "ultralytics-worker", sessionId: "session-ultralytics-worker" },
    new Date("2026-08-27T00:00:00.000Z"),
  ),
  lastSeenAt: "2026-08-27T00:00:00.000Z",
};
