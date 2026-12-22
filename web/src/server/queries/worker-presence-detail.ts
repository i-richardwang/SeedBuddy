import { eq } from "drizzle-orm";

import type { WorkbenchUser } from "../../domain/auth/schema";
import { workerPresence } from "../../domain/workers/presence";
import type {
  WorkerAges,
  WorkerPresenceDetail,
} from "../../domain/workers/read-model";
import {
  removesWorker,
  type WorkerActivity,
} from "../../domain/workers/schema";
import { attemptIsActive } from "../inference/public";
import { type Executor, operationTime, snapshot } from "../infra/db/client";
import { inferenceAttempts, models, trainingJobs } from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { runIsHeld } from "../training/public";
import { listEnrolledWorkers, listWorkers } from "../workers/public";
import { imageFilenames } from "./image-filenames";

// Keyed by workerId because only a worker's current session holds work.
async function inferenceActivity(
  at: Date,
  db: Executor,
): Promise<Map<string, WorkerActivity>> {
  const rows = await db
    .select({
      workerId: inferenceAttempts.workerId,
      digest: inferenceAttempts.imageId,
    })
    .from(inferenceAttempts)
    .where(attemptIsActive(at));
  const filenames = await imageFilenames(
    rows.map((row) => row.digest),
    db,
  );
  return new Map(
    rows.map((row) => [
      row.workerId,
      {
        kind: "inference",
        subject: {
          digest: row.digest,
          filename: filenames.get(row.digest) ?? null,
        },
      },
    ]),
  );
}

async function trainingActivity(
  at: Date,
  db: Executor,
): Promise<Map<string, WorkerActivity>> {
  const rows = await db
    .select({
      workerId: trainingJobs.workerId,
      runId: trainingJobs.id,
      modelId: trainingJobs.modelId,
      scopeLabel: trainingJobs.scopeLabel,
      modelName: models.name,
    })
    .from(trainingJobs)
    .innerJoin(models, eq(models.id, trainingJobs.modelId))
    .where(runIsHeld(at));
  return new Map(
    rows.flatMap((row) =>
      row.workerId
        ? [
            [
              row.workerId,
              {
                kind: "training",
                subject: {
                  runId: row.runId,
                  modelId: row.modelId,
                  scopeLabel: row.scopeLabel,
                  modelName: row.modelName,
                },
              },
            ] as const,
          ]
        : [],
    ),
  );
}

export async function workerPresenceDetail(
  reader: Pick<WorkbenchUser, "id" | "role">,
): Promise<WorkerPresenceDetail> {
  return snapshot(async (db) => {
    const at = await operationTime(db);
    const age = (timestamp: string) =>
      Math.max(0, Math.floor((at.getTime() - Date.parse(timestamp)) / 1000));
    const [enrolled, sessions, inference, training] = await Promise.all([
      listEnrolledWorkers(db),
      listWorkers(db),
      inferenceActivity(at, db),
      trainingActivity(at, db),
    ]);
    const sessionOf = new Map(
      sessions.map((session) => [session.workerId, session]),
    );
    const workers = enrolled.map(({ workerId, owner }) => {
      const worker = {
        workerId,
        ownerName: owner?.name ?? null,
        removable: removesWorker(reader, owner?.id ?? null),
      };
      const session = sessionOf.get(workerId);
      if (!session) {
        return {
          ...worker,
          presence: "offline" as const,
          lastSeenSeconds: null,
          activity: null,
          hardware: null,
        };
      }
      return {
        ...worker,
        presence: workerPresence(session.lastSeenAt, at),
        lastSeenSeconds: age(session.lastSeenAt),
        activity: inference.get(workerId) ?? training.get(workerId) ?? null,
        hardware: session.hardware,
      };
    });
    return {
      stamp: documentDigest(
        workers.map(({ lastSeenSeconds: _age, ...worker }) => worker),
      ),
      workers,
    };
  });
}

export async function workerPresenceStamp(
  reader: Pick<WorkbenchUser, "id" | "role">,
): Promise<{ stamp: string; ages: WorkerAges }> {
  const { stamp, workers } = await workerPresenceDetail(reader);
  return {
    stamp,
    ages: Object.fromEntries(
      workers.map((worker) => [worker.workerId, worker.lastSeenSeconds]),
    ),
  };
}
