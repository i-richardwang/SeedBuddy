import { expect, test } from "bun:test";

import { STANDARD_RECIPE } from "../../domain/training/recipes";
import { signInAs } from "../testing/auth";
import { reviewedCorpus } from "../testing/corpus";
import { singleClassVersion } from "../testing/models";
import {
  recordTestHeartbeat,
  testHeartbeat,
  ULTRALYTICS_RUNTIME,
} from "../testing/workers";
import { controlTrainingRun } from "../training/control";
import {
  claimTrainingRun,
  createTrainingRun,
  renewTrainingRun,
} from "../training/runs";
import { trainingRecordDetail } from "./training-record-detail";

const account = (await signInAs("member")).user.id;

async function managedDetail(modelId: string, runId: string, at?: Date) {
  const detail = await trainingRecordDetail(modelId, runId, account, at);
  if (detail?.kind !== "managed")
    throw new Error("Expected a managed training run");
  return detail;
}

test("a run's detail judges whether it has stalled as of its reading", async () => {
  const {
    version: { modelId },
  } = await reviewedCorpus(
    "stalling",
    ["stalling-a", "stalling-b"],
    await singleClassVersion("stalling-detector", "stalling-v1"),
  );
  const run = await createTrainingRun(
    modelId,
    { recipe: STANDARD_RECIPE, targetWorkerId: null },
    account,
  );
  const heartbeat = {
    ...testHeartbeat("stalling-trainer"),
    runtime: ULTRALYTICS_RUNTIME,
  };
  const worker = await recordTestHeartbeat(heartbeat);
  const start = new Date();
  const after = (minutes: number) =>
    new Date(start.getTime() + minutes * 60_000);
  expect((await claimTrainingRun(worker, start))?.id).toBe(run.id);

  const stall = async (at: Date) =>
    (await managedDetail(modelId, run.id, at)).stall;
  expect(await stall(after(1))).toBeNull();
  expect(await stall(after(16))).toBe("worker-lost");
  for (const minute of [4, 8, 12, 14])
    await renewTrainingRun(run.id, { ...worker, attempt: 1 }, after(minute));
  expect(await stall(after(16))).toBe("no-progress");

  await recordTestHeartbeat(
    {
      ...heartbeat,
      sessionId: "session-stalling-trainer-restarted",
      startedAt: "2026-08-27T01:00:00.000Z",
    },
    after(17),
  );
  expect(await stall(after(17))).toBe("worker-lost");

  await controlTrainingRun(modelId, run.id, 1, { action: "cancel" }, account);
  expect(await stall(after(16))).toBeNull();
});

test("a paused run names the run of its model it waits for", async () => {
  const {
    version: { modelId },
  } = await reviewedCorpus(
    "waiting",
    ["waiting-a", "waiting-b"],
    await singleClassVersion("waiting-detector", "waiting-v1"),
  );
  const paused = await createTrainingRun(
    modelId,
    { recipe: STANDARD_RECIPE, targetWorkerId: null },
    account,
  );
  await controlTrainingRun(modelId, paused.id, 0, { action: "pause" }, account);
  const blockedBy = async () =>
    (await managedDetail(modelId, paused.id)).blockedByRunId;
  expect(await blockedBy()).toBeNull();

  const active = await createTrainingRun(
    modelId,
    { recipe: STANDARD_RECIPE, targetWorkerId: null },
    account,
  );
  expect(await blockedBy()).toBe(active.id);
  expect((await managedDetail(modelId, active.id)).blockedByRunId).toBeNull();

  await controlTrainingRun(
    modelId,
    active.id,
    0,
    { action: "cancel" },
    account,
  );
  expect(await blockedBy()).toBeNull();
});
