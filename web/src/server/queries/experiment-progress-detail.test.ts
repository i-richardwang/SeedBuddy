import { expect, test } from "bun:test";

import { database } from "../infra/db/client";
import { agentProposal } from "../testing/annotation";
import { observedTwice } from "../testing/experiments";
import { imageDigest } from "../testing/images";
import { seedInferenceTaskFailure } from "../testing/inference";
import { experimentProgressDetail } from "./experiment-progress-detail";
import { listImageCells } from "./experiment-records";

test("a photograph waits exactly while its state is pending", async () => {
  const { experiment, version } = await observedTwice("Progress states");
  const failed = await imageDigest("Progress states-a2");
  const proposed = await imageDigest("Progress states-b1");
  await seedInferenceTaskFailure(
    { versionId: version.id, digest: failed },
    "unreadable",
  );
  await agentProposal({ digest: proposed, modelId: experiment.modelId });
  const db = await database();
  const cells = await listImageCells(experiment, db, { units: "all" });
  expect(
    Object.fromEntries(cells.map((cell) => [cell.digest, cell.state])),
  ).toMatchObject({
    [failed]: "failed",
    [proposed]: "pending",
  });
  expect(cells.find((cell) => cell.digest === proposed)?.hasPendingAi).toBe(
    true,
  );
  expect(await experimentProgressDetail(experiment.id)).toEqual({
    photographs: cells.length,
    waiting: cells.filter((cell) => cell.state === "pending").length,
  });
  expect(await experimentProgressDetail(experiment.id)).toEqual({
    photographs: 3,
    waiting: 1,
  });
  expect(await experimentProgressDetail(crypto.randomUUID())).toBeNull();
});
