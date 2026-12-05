import { expect, test } from "bun:test";

import { signInAs } from "../testing/auth";
import { recipe, trainingModel } from "../testing/training";
import { recordTestHeartbeat, trainingHeartbeat } from "../testing/workers";
import {
  claimTrainingRun,
  controlTrainingRun,
  createTrainingRun,
} from "../training/public";
import { enrollWorker, removeWorker } from "../workers/public";
import { workbenchStatus } from "./workbench-status";

test("compute includes other accounts' online workers and only counts occupied training leases", async () => {
  const owner = (await signInAs("member")).user.id;
  const reader = (await signInAs("member")).user.id;
  const at = new Date("2140-01-02T00:00:00Z");
  const worker = {
    workerId: "telemetry-personal",
    sessionId: "telemetry-session",
  };
  await enrollWorker(worker.workerId, owner);
  await recordTestHeartbeat(trainingHeartbeat(worker, at), at);
  const model = await trainingModel("telemetry-model");
  const run = await createTrainingRun(
    model,
    { recipe, targetWorkerId: worker.workerId },
    owner,
  );
  try {
    expect(await workbenchStatus(reader, at)).toMatchObject({
      onlineWorkers: 1,
      busyTrainingWorkers: 0,
    });
    expect((await claimTrainingRun(worker, at))?.id).toBe(run.id);
    expect(await workbenchStatus(reader, at)).toMatchObject({
      onlineWorkers: 1,
      busyTrainingWorkers: 1,
    });
    const later = new Date(at.getTime() + 600_000);
    expect(await workbenchStatus(reader, later)).toMatchObject({
      onlineWorkers: 0,
      busyTrainingWorkers: 0,
    });
    await recordTestHeartbeat(trainingHeartbeat(worker, at), later);
    expect(await workbenchStatus(reader, later)).toMatchObject({
      onlineWorkers: 1,
      busyTrainingWorkers: 0,
    });
  } finally {
    await controlTrainingRun(model, run.id, 1, { action: "cancel" }, owner);
    await removeWorker(worker.workerId);
  }
});
