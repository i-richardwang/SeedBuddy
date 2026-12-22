import { expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";

import { failureCategory } from "../src/domain/errors";
import { WORKER_SESSION_LEASE_SECONDS } from "../src/domain/workers/presence";
import type { ActiveWork } from "../src/domain/workers/schema";
import {
  claimInferenceTask,
  failInferenceTask,
  maintainInferenceTasks,
} from "../src/server/inference/public";
import {
  database,
  operationTime,
  transaction,
} from "../src/server/infra/db/client";
import {
  inferenceAttempts,
  inferenceTasks,
  trainingJobs,
  workerSessions,
  workers,
} from "../src/server/infra/db/schema";
import { signInAs } from "../src/server/testing/auth";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../src/server/testing/contention";
import { observeImages } from "../src/server/testing/experiments";
import {
  epochReport,
  recipe,
  trainer,
  trainerHolds,
  trainingModel,
} from "../src/server/testing/training";
import {
  recordTestHeartbeat,
  trainingHeartbeat,
} from "../src/server/testing/workers";
import {
  claimTrainingRun,
  controlTrainingRun,
  createTrainingRun,
  enterTrainingPhase,
  failTrainingRun,
  recordTrainingEpoch,
} from "../src/server/training/public";
import {
  claimSlot,
  lockWorkerSession,
  recordWorkerHeartbeat,
} from "../src/server/workers/public";

const account = (await signInAs("member")).user.id;

type Trainer = Awaited<ReturnType<typeof trainer>>;

async function slotOf({ workerId }: Trainer): Promise<ActiveWork | null> {
  const [row] = await (
    await database()
  )
    .select({ slot: workerSessions.slot })
    .from(workerSessions)
    .where(eq(workerSessions.workerId, workerId));
  return row?.slot ?? null;
}

async function startRun(name: string, targetWorkerId: string) {
  const modelId = await trainingModel(name);
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId },
    account,
  );
  return { modelId, runId: run.id };
}

/** Frees whatever a worker holds, the way it reports its own failures. */
async function abandon(worker: Trainer) {
  const slot = await slotOf(worker);
  if (slot?.kind === "training")
    await failTrainingRun(slot.runId, "stopped", {
      ...worker,
      attempt: slot.attempt,
    });
  if (slot?.kind === "inference")
    await failInferenceTask(
      slot,
      { code: "invalid_input", message: "stopped" },
      { ...worker, attempt: slot.attempt },
    );
}

test("a worker claiming both kinds of work at once receives only one", async () => {
  const worker = await trainer("one-slot");
  await observeImages("one-slot", ["one-slot-a", "one-slot-b"]);
  await startRun("one-slot-training", worker.workerId);
  const [training, inference] = await Promise.all([
    claimTrainingRun(worker),
    claimInferenceTask(worker),
  ]);
  expect([training, inference].filter(Boolean)).toHaveLength(1);
  expect((await slotOf(worker))?.kind).toBe(
    training ? "training" : "inference",
  );

  // The other kind stays refused until the slot is empty.
  expect(
    training
      ? await claimInferenceTask(worker)
      : await claimTrainingRun(worker),
  ).toBeNull();
  await abandon(worker);
  expect(await slotOf(worker)).toBeNull();
  const run = training ? null : await claimTrainingRun(worker);
  if (!training) expect(run).not.toBeNull();
  await abandon(worker);
});

/**
 * Holds the worker's session while `work` runs, then takes the row that work ends. Had the work
 * taken that row before waiting for the session, the two would deadlock.
 */
async function takesSessionFirst(
  worker: Trainer,
  target: ActiveWork,
  work: () => Promise<unknown>,
) {
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holder = transaction(async (db) => {
    await db
      .select()
      .from(workerSessions)
      .where(eq(workerSessions.workerId, worker.workerId))
      .for("update");
    locked.resolve();
    await release.promise;
    const noWait = { noWait: true } as const;
    if (target.kind === "training")
      await db
        .select()
        .from(trainingJobs)
        .where(eq(trainingJobs.id, target.runId))
        .for("update", noWait);
    else
      await db
        .select()
        .from(inferenceTasks)
        .where(
          and(
            eq(inferenceTasks.imageId, target.digest),
            eq(inferenceTasks.modelVersionId, target.versionId),
          ),
        )
        .for("update", noWait);
  });
  await Promise.race([locked.promise, holder]);
  const waiting = work();
  try {
    await waitForLockContention(testDatabaseUrl!);
  } finally {
    release.resolve();
    await Promise.all([holder, waiting]);
  }
  expect(await slotOf(worker)).toBeNull();
}

contendedTest(
  "ending training takes the worker session before the run",
  async () => {
    const worker = await trainer("training-order");
    const { modelId, runId } = await startRun(
      "training-order",
      worker.workerId,
    );
    const claim = async () => {
      const run = await claimTrainingRun(worker);
      return { kind: "training", runId, attempt: run!.attempt } as const;
    };
    const control = (
      attempt: number,
      action: Parameters<typeof controlTrainingRun>[3],
    ) => controlTrainingRun(modelId, runId, attempt, action, account);
    const resume = {
      action: "resume",
      targetWorkerId: null,
      restart: false,
    } as const;

    const paused = await claim();
    await takesSessionFirst(worker, paused, () =>
      control(paused.attempt, { action: "pause" }),
    );
    expect(await trainerHolds(runId, worker)).toBe(false);

    await control(paused.attempt, resume);
    const failed = await claim();
    await takesSessionFirst(worker, failed, () =>
      failTrainingRun(runId, "stopped", { ...worker, ...failed }),
    );
    await control(failed.attempt, { action: "cancel" });
  },
);

contendedTest(
  "ending inference takes the worker session before the task",
  async () => {
    const worker = await trainer("inference-order");
    await observeImages("inference-order", ["order-a", "order-b"]);
    const claim = async (at?: Date) => {
      await trainer(worker.workerId, at);
      const claimed = await claimInferenceTask(worker, at);
      return {
        kind: "inference",
        versionId: claimed!.manifest.modelVersionId,
        digest: claimed!.image,
        attempt: claimed!.attempt,
      } as const;
    };

    const failed = await claim();
    await takesSessionFirst(worker, failed, () =>
      failInferenceTask(
        failed,
        { code: "invalid_input", message: "stopped" },
        { ...worker, attempt: failed.attempt },
      ),
    );

    const later = new Date(Date.now() + 3600_000);
    const expired = await claim(later);
    const lapsed = new Date(
      later.getTime() + WORKER_SESSION_LEASE_SECONDS * 1000,
    );
    await takesSessionFirst(worker, expired, () =>
      maintainInferenceTasks(lapsed),
    );
  },
);

contendedTest(
  "claims, heartbeats, pauses, failures and reclamation leave slots and work in agreement",
  async () => {
    const workers = await Promise.all(
      Array.from({ length: 4 }, (_, n) => trainer(`storm-${n}`)),
    );
    await observeImages(
      "storm",
      Array.from({ length: 12 }, (_, n) => `storm-${n}`),
    );
    const runs: Awaited<ReturnType<typeof startRun>>[] = [];
    for (const [n, worker] of workers.entries())
      runs.push(await startRun(`storm-${n}`, worker.workerId));
    const db = await database();
    const attemptOf = async (runId: string) =>
      (
        await db
          .select({ attempt: trainingJobs.attempt })
          .from(trainingJobs)
          .where(eq(trainingJobs.id, runId))
      )[0]!.attempt;
    const errors: unknown[] = [];
    const attempted = async (work: Promise<unknown>) => {
      try {
        await work;
      } catch (error) {
        // Losing a race is a domain conflict; a deadlock is a database error.
        if (failureCategory(error) === null) errors.push(error);
      }
    };

    for (let round = 0; round < 25; round++) {
      const lapse = new Date(
        Date.now() + (WORKER_SESSION_LEASE_SECONDS + 5) * 1000,
      );
      await Promise.all(
        workers.flatMap((worker, n) => {
          const { modelId, runId } = runs[n]!;
          const attempt = attemptOf(runId);
          const user = async (
            control: Parameters<typeof controlTrainingRun>[3],
          ) =>
            controlTrainingRun(modelId, runId, await attempt, control, account);
          const heartbeat = async () => {
            const slot = await slotOf(worker);
            await recordTestHeartbeat({
              ...trainingHeartbeat(worker, new Date()),
              ...(slot && { activeWork: slot }),
            });
          };
          return [
            attempted(heartbeat()),
            attempted(claimTrainingRun(worker)),
            attempted(claimInferenceTask(worker)),
            attempted(user({ action: "pause" })),
            attempted(
              user({ action: "resume", targetWorkerId: null, restart: false }),
            ),
            attempted(
              attempt.then(async (attempt) => {
                const owner = { ...worker, attempt };
                await enterTrainingPhase(runId, "training", owner);
                await recordTrainingEpoch(runId, epochReport(1), owner);
              }),
            ),
            attempted(abandon(worker)),
            attempted(maintainInferenceTasks(round % 3 ? undefined : lapse)),
          ];
        }),
      );
      expect(errors).toEqual([]);

      // Between rounds every slot and the row it names say the same thing.
      const held = [
        ...(
          await db
            .select()
            .from(inferenceAttempts)
            .where(eq(inferenceAttempts.status, "running"))
        ).map((row) => ({
          workerId: row.workerId,
          slot: {
            kind: "inference",
            versionId: row.modelVersionId,
            digest: row.imageId,
            attempt: row.attempt,
          },
        })),
        ...(
          await db
            .select()
            .from(trainingJobs)
            .where(eq(trainingJobs.status, "running"))
        ).map((row) => ({
          workerId: row.workerId,
          slot: { kind: "training", runId: row.id, attempt: row.attempt },
        })),
      ].filter(({ workerId }) => workerId?.startsWith("storm-"));
      const slots = await db
        .select({
          workerId: workerSessions.workerId,
          slot: workerSessions.slot,
        })
        .from(workerSessions)
        .where(
          sql`${workerSessions.workerId} like 'storm-%' and ${workerSessions.slot} is not null`,
        );
      const byWorker = (a: { workerId: string | null }, b: typeof a) =>
        a.workerId!.localeCompare(b.workerId!);
      expect(slots.sort(byWorker)).toEqual(held.sort(byWorker) as typeof slots);
    }
    for (const [n, worker] of workers.entries()) {
      await abandon(worker);
      const { modelId, runId } = runs[n]!;
      await attempted(
        controlTrainingRun(
          modelId,
          runId,
          await attemptOf(runId),
          { action: "cancel" },
          account,
        ),
      );
    }
  },
  60_000,
);

/** Runs `work` while another transaction holds the worker's session row, and `meanwhile` in between. */
async function whileSessionHeld<T>(
  worker: Trainer,
  waiting: number,
  work: () => Promise<T>,
  meanwhile: () => Promise<unknown>,
): Promise<T> {
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const holder = transaction(async (db) => {
    await lockWorkerSession(worker, db);
    locked.resolve();
    await release.promise;
  });
  await Promise.race([locked.promise, holder]);
  const working = work();
  try {
    await waitForLockContention(testDatabaseUrl!, waiting);
    await meanwhile();
  } finally {
    release.resolve();
    await Promise.allSettled([holder, working]);
  }
  return working;
}

const databaseTime = async () => operationTime(await database());

contendedTest(
  "a heartbeat that waits past the end of its lease loses its work",
  async () => {
    const worker = await trainer("late-heartbeat");
    const work = { kind: "training", runId: "late", attempt: 1 } as const;
    const db = await database();
    await claimSlot(worker, work, await databaseTime(), db);
    const leaseExpiresAt = new Date((await databaseTime()).getTime() + 1_000);
    await db
      .update(workerSessions)
      .set({ leaseExpiresAt })
      .where(eq(workerSessions.workerId, worker.workerId));
    const receipt = await whileSessionHeld(
      worker,
      1,
      () =>
        recordWorkerHeartbeat({
          ...trainingHeartbeat(worker, new Date()),
          activeWork: work,
        }),
      async () => {
        expect((await databaseTime()).getTime()).toBeLessThan(
          leaseExpiresAt.getTime(),
        );
        while ((await databaseTime()) <= leaseExpiresAt) await Bun.sleep(50);
      },
    );
    expect(receipt.activeWorkHeld).toBe(false);
    expect(await slotOf(worker)).toBeNull();
    expect(Date.parse(receipt.serverTime)).toBeGreaterThan(
      leaseExpiresAt.getTime(),
    );
  },
);

contendedTest(
  "heartbeats that waited together never shorten the lease",
  async () => {
    const worker = await trainer("twin-heartbeat");
    let released = new Date(0);
    const receipts = await whileSessionHeld(
      worker,
      2,
      () =>
        Promise.all(
          [0, 1].map(() =>
            recordWorkerHeartbeat(trainingHeartbeat(worker, new Date())),
          ),
        ),
      async () => {
        await Bun.sleep(100);
        released = await databaseTime();
      },
    );
    // Both took their time after the wait, so whichever wrote last wrote the later lease.
    for (const { serverTime } of receipts)
      expect(Date.parse(serverTime)).toBeGreaterThanOrEqual(released.getTime());
    const [row] = await (
      await database()
    )
      .select({ leaseExpiresAt: workerSessions.leaseExpiresAt })
      .from(workerSessions)
      .where(eq(workerSessions.workerId, worker.workerId));
    expect(row!.leaseExpiresAt.getTime()).toBe(
      Math.max(
        ...receipts.map(({ leaseExpiresAt }) => Date.parse(leaseExpiresAt)),
      ),
    );
  },
);

contendedTest("two first heartbeats register one session", async () => {
  const workerId = "first-heartbeats";
  await (
    await database()
  )
    .insert(workers)
    .values({ id: workerId, tokenHash: workerId, enrolledAt: new Date() });
  const heartbeat = trainingHeartbeat(
    { workerId, sessionId: `${workerId}-session` },
    new Date(),
  );
  const receipts = await Promise.all(
    [0, 1].map(() => recordWorkerHeartbeat(heartbeat)),
  );
  for (const { sessionId, leaseExpiresAt, serverTime } of receipts) {
    expect(sessionId).toBe(heartbeat.sessionId);
    expect(Date.parse(leaseExpiresAt) - Date.parse(serverTime)).toBe(
      WORKER_SESSION_LEASE_SECONDS * 1000,
    );
  }
});
