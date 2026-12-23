import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { storeAnnotation } from "../annotations/public";
import {
  archiveExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
} from "../experiments/public";
import { maintainInferenceTasks, readInferenceTask } from "../inference/public";
import { database } from "../infra/db/client";
import { modelSamples } from "../infra/db/schema";
import { createModel, setCurrentVersion } from "../models/public";
import { agentProposal } from "../testing/annotation";
import { snapshotImages } from "../testing/corpus";
import { observeImages, observeImagesForModel } from "../testing/experiments";
import { countedResult } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { registerTrainedVersion, singleClassVersion } from "../testing/models";
import { ULTRALYTICS_RUNTIME } from "../testing/workers";
import { experimentPage } from "./experiment-page";
import { listExperimentOverviews } from "./list-experiment-overviews";
import { listModelOverviews } from "./list-model-overviews";
import { modelDetail } from "./model-detail";
import { versionComparisonDetail } from "./version-comparison-detail";

test("a candidate is scored against the reviewers' counts on the held-out images both versions have read", async () => {
  const baseline = await singleClassVersion("compare-detector", "compare-v1");
  const candidate = await registerTrainedVersion(
    "compare-detector",
    "compare-v2",
  );
  const [exactForCandidate, exactForCurrent, unreadByCurrent, trained] =
    await snapshotImages(candidate, [
      {
        content: "compare-a",
        split: "val",
        reviewed: { ungerminated: 5, germinated: 3 },
      },
      { content: "compare-b", split: "val", reviewed: { ungerminated: 2 } },
      { content: "compare-c", split: "val", reviewed: { ungerminated: 1 } },
      { content: "compare-d", split: "train", reviewed: { ungerminated: 4 } },
    ]);
  const read = async (
    version: typeof baseline,
    content: string,
    digest: string,
    counted: Record<string, number>,
  ) => {
    const runtime = ULTRALYTICS_RUNTIME;
    await seedDetectionResult(
      { versionId: version.id, digest },
      await countedResult(version, content, counted, runtime),
      { runtime: runtime },
    );
  };
  await read(candidate, "compare-a", exactForCandidate!, {
    ungerminated: 5,
    germinated: 3,
  });
  await read(candidate, "compare-b", exactForCurrent!, { ungerminated: 3 });
  await read(candidate, "compare-c", unreadByCurrent!, { ungerminated: 1 });
  await read(baseline, "compare-a", exactForCandidate!, { ungerminated: 8 });
  await read(baseline, "compare-b", exactForCurrent!, { ungerminated: 2 });

  // Exercise both sides of the legacy guard even if membership no longer matches the frozen split.
  await (
    await database()
  )
    .update(modelSamples)
    .set({ split: "val" })
    .where(
      and(
        eq(modelSamples.modelId, candidate.modelId),
        eq(modelSamples.imageId, trained!),
      ),
    );
  const comparison = await versionComparisonDetail(
    candidate.modelId,
    candidate.id,
  );
  expect(comparison).toMatchObject({
    currentVersionId: baseline.id,
    heldOut: 3,
    candidate: { read: 3, failed: 0 },
    current: { read: 2, failed: 0 },
    scored: 2,
    accuracy: {
      candidate: { meanError: { ungerminated: 0.5, germinated: 0 } },
      current: { meanError: { ungerminated: 1.5, germinated: 1.5 } },
    },
  });
  expect(comparison!.images.map((image) => image.digest)).not.toContain(
    trained,
  );
  expect(
    comparison!.images.find((image) => image.digest === unreadByCurrent)
      ?.current,
  ).toBeNull();

  const versions = (await modelDetail(candidate.modelId, "viewer"))!.versions;
  expect(
    versions.map(({ version, trainingRunId, current, comparison }) => ({
      id: version.id,
      trainingRunId,
      current,
      scored: comparison?.scored ?? null,
    })),
  ).toEqual([
    {
      id: candidate.id,
      trainingRunId: "compare-detector.compare-v2.run",
      current: false,
      scored: 2,
    },
    {
      id: baseline.id,
      trainingRunId: `${baseline.id}.run`,
      current: true,
      scored: null,
    },
  ]);

  await setCurrentVersion({ model: candidate.modelId, version: candidate.id });
  const reversed = await versionComparisonDetail(
    candidate.modelId,
    baseline.id,
  );
  expect(reversed?.heldOut).toBe(3);
  expect(reversed?.images.map((i) => i.digest)).not.toContain(trained);
  expect(
    reversed?.images.find((i) => i.digest === exactForCurrent)?.filename,
  ).toBe("compare-b.jpg");
  expect(
    await versionComparisonDetail(candidate.modelId, candidate.id),
  ).toBeNull();
});

test("following and archived experiments resolve and report independent versions", async () => {
  const first = await singleClassVersion("impact-model", "first");
  const candidate = await registerTrainedVersion(first.modelId, "next");
  const following = await observeImages(
    "Follow impact",
    ["impact-waiting", "impact-confirmed"],
    first,
  );
  const pinned = await observeImages(
    "Archived impact",
    ["impact-archived"],
    first,
  );
  await storeAnnotation(
    { digest: following.digests[1]!, modelId: first.modelId },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  await agentProposal({
    digest: following.digests[0]!,
    modelId: first.modelId,
  });
  await archiveExperiment({ experiment: pinned.experiment.id });
  expect(
    (await versionComparisonDetail(first.modelId, candidate.id))?.impact,
  ).toEqual({
    followingExperiments: [
      {
        id: following.experiment.id,
        name: following.experiment.name,
        unconfirmedPhotos: 1,
      },
    ],
    unaffectedExperimentsCount: 1,
  });
  await setCurrentVersion({ model: first.modelId, version: candidate.id });
  const catalog = (await listExperimentOverviews()).filter(
    (e) => e.model.id === first.modelId,
  );
  expect(
    catalog.find((e) => e.experiment.id === following.experiment.id),
  ).toMatchObject({ effectiveVersionId: candidate.id, pendingAiImages: 1 });
  expect(
    catalog.find((e) => e.experiment.id === pinned.experiment.id),
  ).toMatchObject({ effectiveVersionId: first.id, pendingAiImages: 0 });
  expect(
    (await listModelOverviews()).find((e) => e.model.id === first.modelId),
  ).toMatchObject({
    pendingAiImages: 1,
    currentVersionId: candidate.id,
    records: { experiments: 2 },
  });
  expect(await modelDetail(first.modelId, "viewer")).toMatchObject({
    activeExperimentsCount: 1,
    aiReview: { pendingImages: 1 },
  });
  expect(
    await modelDetail(first.modelId, "viewer", undefined, "experiments"),
  ).toMatchObject({
    experiments: expect.arrayContaining([
      {
        id: pinned.experiment.id,
        name: pinned.experiment.name,
        pinnedVersionId: first.id,
        effectiveVersionId: first.id,
        archivedAt: expect.any(String),
        units: 1,
        observations: 1,
      },
    ]),
  });
  const page = await experimentPage(following.experiment.id, {
    tab: "treatments",
  });
  expect(page).toMatchObject({
    frame: {
      pendingAiImages: 1,
      firstPendingObservation: following.observation.id,
      firstPendingUnit: expect.any(String),
    },
  });
});

test("archiving before the first version freezes a null binding until reopening", async () => {
  const { id: model } = await createModel({
    id: "frozen-empty",
    name: "Frozen empty",
    classes: ["seed"],
  });
  const { experiment, digests } = await observeImagesForModel(
    "Awaiting a version",
    ["frozen-photo"],
    model,
  );
  const ref = { experiment: experiment.id };
  expect((await archiveExperiment(ref)).pinnedVersionId).toBeNull();
  const first = await registerTrainedVersion(model, "first");
  await setCurrentVersion({ model, version: first.id });
  const candidate = await registerTrainedVersion(model, "next");
  expect(
    await experimentPage(experiment.id, { tab: "treatments" }),
  ).toMatchObject({
    frame: { effectiveVersionId: null, defaultVersionId: first.id },
  });
  expect((await versionComparisonDetail(model, candidate.id))?.impact).toEqual({
    followingExperiments: [],
    unaffectedExperimentsCount: 1,
  });
  await maintainInferenceTasks();
  const target = { digest: digests[0]!, versionId: first.id };
  expect(await readInferenceTask(target)).toBeNull();
  for (const versionId of [candidate.id, null]) {
    await expect(
      setExperimentVersionPin({ ...ref, versionId }),
    ).rejects.toMatchObject({ code: "experiment_archived" });
  }
  expect(
    await experimentPage(experiment.id, { tab: "treatments" }),
  ).toMatchObject({
    frame: { effectiveVersionId: null, defaultVersionId: first.id },
  });
  await unarchiveExperiment(ref);
  await setExperimentVersionPin({ ...ref, versionId: null });
  await maintainInferenceTasks();
  expect(await readInferenceTask(target)).toMatchObject({ status: "queued" });
});
