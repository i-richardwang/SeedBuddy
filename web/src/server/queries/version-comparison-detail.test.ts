import { expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { experimentRequestSchema } from "../../domain/experiments/schema";
import { storeAnnotation } from "../annotations/public";
import { createObservation } from "../experiments/observations";
import {
  archiveExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
  updateExperiment,
} from "../experiments/public";
import { maintainInferenceTasks, readInferenceTask } from "../inference/public";
import { database } from "../infra/db/client";
import { modelSamples } from "../infra/db/schema";
import {
  createModel,
  retireModelVersion,
  setCurrentVersion,
} from "../models/public";
import { agentProposal } from "../testing/annotation";
import { snapshotImages } from "../testing/corpus";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observeImages,
  observeImagesForModel,
  unitsOf,
} from "../testing/experiments";
import { countedInstances, countedResult } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import {
  registerTrainedVersion,
  singleClassVersion,
  trainedVersion,
} from "../testing/models";
import { ULTRALYTICS_RUNTIME } from "../testing/workers";
import { experimentPage } from "./experiment-page";
import { listExperimentOverviews } from "./list-experiment-overviews";
import { listModelOverviews } from "./list-model-overviews";
import { modelDetail } from "./model-detail";
import { versionComparisonDetail } from "./version-comparison-detail";
import { versionImpactDetail } from "./version-impact";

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
        coverage: { previewed: 0, total: 1 },
        missingClasses: [],
        preview: null,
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

test("switching is previewed from the photographs the candidate has already read", async () => {
  const model = "impact-preview";
  const first = await singleClassVersion(model, "first");
  const candidate = await registerTrainedVersion(model, "next");
  const names = ["changes", "steady", "waits", "confirmed"].map(
    (name) => `${model}-${name}`,
  );
  const { experiment, digests } = await observeImages(
    "Preview impact",
    names,
    first,
  );
  await updateExperiment({
    ...experimentRequestSchema
      .omit({ treatments: true, model: true })
      .parse({ name: experiment.name, inoculatedOn: experiment.inoculatedOn }),
    experiment: experiment.id,
    measurement: {
      baselineMode: "fixed_count",
      numeratorClasses: ["ungerminated"],
      defaultInitialCount: 10,
    },
  });
  const read = async (
    version: typeof first,
    counts: (number | undefined)[],
  ) => {
    for (const [index, ungerminated] of counts.entries())
      if (ungerminated !== undefined)
        await seedDetectionResult(
          { versionId: version.id, digest: digests[index]! },
          await countedResult(
            version,
            names[index]!,
            { ungerminated },
            ULTRALYTICS_RUNTIME,
          ),
          { runtime: ULTRALYTICS_RUNTIME },
        );
  };
  await read(first, [4, 6, 6, 1]);
  await storeAnnotation(
    { digest: digests[3]!, modelId: model },
    countedInstances({ ungerminated: 4 }),
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  // A confirmed photograph keeps its annotation, whatever the candidate reads on it.
  await read(candidate, [8, 6, undefined, 9]);

  const impact = async () =>
    (await versionComparisonDetail(model, candidate.id))!.impact
      .followingExperiments;
  const moved = {
    changed: 1,
    lost: 0,
    gained: 0,
    meansLost: 0,
    meansGained: 0,
  };
  expect(await impact()).toEqual([
    {
      id: experiment.id,
      name: experiment.name,
      coverage: { previewed: 2, total: 3 },
      missingClasses: [],
      preview: {
        rateKind: "rate",
        // The mean of 4, 6, 6 and 4 becomes that of 8, 6, 6 and 4.
        count: { ...moved, meanShift: 1 },
        rate: { ...moved, meanShift: expect.closeTo(0.1, 6) },
      },
    },
  ]);
});

test("a candidate without the denominator's class is said to lose every rate, read or not", async () => {
  // "ungerminated + germinated" becomes "germinated" alone.
  const { id: model } = await createModel({
    id: "impact-classes",
    name: "Impact classes",
    classes: ["ungerminated", "germinated"],
  });
  const first = await registerTrainedVersion(model, "first");
  await setCurrentVersion({ model, version: first.id });
  const candidate = await registerTrainedVersion(
    model,
    "next",
    "image",
    undefined,
    ["germinated"],
  );
  const { experiment, digests } = await observeImages(
    "Lost denominator",
    ["impact-classes-a", "impact-classes-b"],
    first,
  );
  await updateExperiment({
    ...experimentRequestSchema
      .omit({ treatments: true, model: true })
      .parse({ name: experiment.name, inoculatedOn: experiment.inoculatedOn }),
    experiment: experiment.id,
    measurement: {
      baselineMode: "same_day",
      numeratorClasses: ["germinated"],
      denominatorClasses: ["ungerminated", "germinated"],
    },
  });
  const read = async (
    version: typeof first,
    index: number,
    counts: Record<string, number>,
  ) =>
    seedDetectionResult(
      { versionId: version.id, digest: digests[index]! },
      await countedResult(
        version,
        ["impact-classes-a", "impact-classes-b"][index]!,
        counts,
        ULTRALYTICS_RUNTIME,
      ),
      { runtime: ULTRALYTICS_RUNTIME },
    );
  for (const index of [0, 1])
    await read(first, index, { ungerminated: 6, germinated: 4 });
  const impact = async () =>
    (await versionImpactDetail(model, candidate.id)).followingExperiments;

  const unread = {
    id: experiment.id,
    name: experiment.name,
    coverage: { previewed: 0, total: 2 },
    missingClasses: ["ungerminated"],
    preview: null,
  };
  expect(await impact()).toEqual([unread]);
  for (const index of [0, 1]) await read(candidate, index, { germinated: 4 });
  // A visible proportion reads both its counts off one photograph, so the count goes with the rate.
  const lost = {
    changed: 0,
    lost: 2,
    gained: 0,
    meanShift: null,
    meansLost: 1,
    meansGained: 0,
  };
  expect(await impact()).toEqual([
    {
      ...unread,
      coverage: { previewed: 2, total: 2 },
      preview: { rateKind: "visible_proportion", count: lost, rate: lost },
    },
  ]);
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

test("a version is not scored on another photograph of a dish either one trained on", async () => {
  const baseline = await singleClassVersion("leak-detector", "leak-v1");
  const model = baseline.modelId;
  const candidate = await registerTrainedVersion(model, "leak-v2");
  const reviewed = { ungerminated: 1 };
  await snapshotImages(baseline, [
    { content: "leak-current-day1", split: "train", reviewed },
  ]);
  const [, , ...heldOut] = await snapshotImages(candidate, [
    { content: "leak-candidate-day1", split: "train", reviewed },
    { content: "leak-candidate-day1-b", split: "train", reviewed },
    { content: "leak-candidate-day2", split: "val", reviewed },
    { content: "leak-current-day2", split: "val", reviewed },
    { content: "leak-fresh-day1", split: "val", reviewed },
    { content: "leak-fresh-day2", split: "val", reviewed },
    { content: "leak-unplaced", split: "val", reviewed },
  ]);
  const scored = async () =>
    (await versionComparisonDetail(model, candidate.id))?.heldOut;
  expect(await scored()).toBe(heldOut.length);

  const place = async (name: string, days: Record<string, string>[]) => {
    const experiment = await createExperiment({
      model,
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "A", replicates: 3 }],
    });
    const units = await unitsOf(experiment.id);
    for (const [index, contents] of days.entries()) {
      const observation = await createObservation({
        experiment: experiment.id,
        observedOn: `2026-08-0${index + 2}`,
        note: "",
      });
      await assignImages(experiment.id, observation.id, units, contents);
    }
  };
  await place("Leaking dishes", [
    {
      "A-1": "leak-candidate-day1",
      "A-2": "leak-current-day1",
      "A-3": "leak-fresh-day1",
    },
    {
      "A-1": "leak-candidate-day2",
      "A-2": "leak-current-day2",
      "A-3": "leak-fresh-day2",
    },
  ]);
  expect(await scored()).toBe(heldOut.length - 2);
  // A second experiment with the same photographs counts no image twice.
  await place("Leaking dishes again", [
    { "A-1": "leak-candidate-day1" },
    { "A-1": "leak-candidate-day2" },
    { "A-1": "leak-candidate-day1-b" },
  ]);
  expect(await scored()).toBe(heldOut.length - 2);
});

test("versionImpactDetail rejects retired versions", async () => {
  const version = await trainedVersion("impact-retired");
  const next = await registerTrainedVersion(version.modelId, "impact-next");
  await setCurrentVersion({ model: version.modelId, version: next.id });
  await retireModelVersion({ model: version.modelId, version: version.id });
  await expect(
    versionImpactDetail(version.modelId, version.id),
  ).rejects.toMatchObject({ code: "model_version_not_found" });
});
