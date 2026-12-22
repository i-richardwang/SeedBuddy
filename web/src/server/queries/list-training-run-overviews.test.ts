import { expect, test } from "bun:test";

import { signInAs } from "../testing/auth";
import {
  epochReport,
  recipe,
  trainer,
  trainingModel,
} from "../testing/training";
import {
  claimTrainingRun,
  createTrainingRun,
  enterTrainingPhase,
  failTrainingRun,
  recordTrainingEpoch,
} from "../training/runs";
import { listTrainingRunOverviews } from "./list-training-run-overviews";

const account = (await signInAs("member")).user.id;

test("training overviews list the model’s runs", async () => {
  const modelId = await trainingModel("overview-runs");
  const owner = await trainer("listing-trainer");
  const first = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: owner.workerId },
    account,
  );
  expect((await claimTrainingRun(owner))?.id).toBe(first.id);
  await failTrainingRun(first.id, "stopped", owner);
  const next = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: owner.workerId },
    account,
  );
  expect((await claimTrainingRun(owner))?.id).toBe(next.id);
  await failTrainingRun(next.id, "stopped", owner);
  expect(
    (await listTrainingRunOverviews({ modelId }))
      .map(({ run }) => run.id)
      .sort(),
  ).toEqual([first.id, next.id, `${modelId}.training-v1.run`].sort());
});

test("training overviews count epochs only from the current attempt", async () => {
  const modelId = await trainingModel("overview-epochs");
  const owner = await trainer("listing-epoch-trainer");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: owner.workerId },
    account,
  );
  const start = new Date();
  expect((await claimTrainingRun(owner, start))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", owner, start);
  await recordTrainingEpoch(run.id, epochReport(1), owner, start);
  await recordTrainingEpoch(run.id, epochReport(2), owner, start);
  const expired = new Date(start.getTime() + 10 * 60 * 1000);
  await trainer(owner.workerId, expired);
  const nextOwner = { ...owner, attempt: 2 };
  expect((await claimTrainingRun(nextOwner, expired))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", nextOwner, expired);
  await recordTrainingEpoch(run.id, epochReport(1), nextOwner, expired);
  expect(
    (await listTrainingRunOverviews({ modelId })).filter(
      (row) => row.run.id === run.id,
    ),
  ).toMatchObject([
    {
      scopeLabel: "",
      run: { id: run.id },
      completed: 1,
    },
  ]);
  await failTrainingRun(run.id, "stopped", nextOwner);
});
