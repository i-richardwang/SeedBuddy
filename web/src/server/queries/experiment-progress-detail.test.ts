import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { database } from "../infra/db/client";
import { inferenceTasks } from "../infra/db/schema";
import { agentProposal } from "../testing/annotation";
import { observedTwice } from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import {
  seedDetectionResult,
  seedInferenceTaskFailure,
} from "../testing/inference";
import { ultralyticsWorker } from "../testing/workers";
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
  const cells = await listImageCells(experiment.id, db, { units: "all" });
  expect(
    Object.fromEntries(cells.map((cell) => [cell.digest, cell.state])),
  ).toMatchObject({
    [failed]: "failed",
    [proposed]: "pending",
  });
  expect(cells.find((cell) => cell.digest === proposed)?.hasPendingAi).toBe(
    true,
  );
  const before = await experimentProgressDetail(experiment.id);
  expect(before).toMatchObject({
    photographs: cells.length,
    waiting: cells.filter((cell) => cell.state === "pending").length,
  });
  expect(before).toMatchObject({ photographs: 3, waiting: 1 });
  expect(await experimentProgressDetail(experiment.id)).toEqual(before);

  // One photograph is read as another starts waiting, so the counts alone stand still.
  await seedDetectionResult(
    { versionId: version.id, digest: proposed },
    countedImageResult(version, proposed, 1),
    ultralyticsWorker,
  );
  await db
    .delete(inferenceTasks)
    .where(
      and(
        eq(inferenceTasks.modelVersionId, version.id),
        eq(inferenceTasks.imageId, failed),
      ),
    );
  const after = await experimentProgressDetail(experiment.id);
  expect(after).toMatchObject({ photographs: 3, waiting: 1 });
  expect(after!.waitingDigest).not.toBe(before!.waitingDigest);
  expect(await experimentProgressDetail(crypto.randomUUID())).toBeNull();
});
