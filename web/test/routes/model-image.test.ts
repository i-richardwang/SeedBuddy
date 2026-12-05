import { expect, test } from "bun:test";
import type { z } from "zod";

import { imageReturnTarget } from "../../src/features/annotation/return-to-review";
import { Route as ModelRoute } from "../../src/routes/_workbench/models.$model";
import { Route as ModelImageRoute } from "../../src/routes/_workbench/models.$model_.images.$digest";
import {
  appendChanges,
  createChangeset,
  submitChangeset,
} from "../../src/server/annotations/public";
import { addModelSamples, listModelTags } from "../../src/server/corpus/public";
import { createObservation } from "../../src/server/experiments/observations";
import { assignObservationImages } from "../../src/server/experiments/public";
import { retryInferenceTask } from "../../src/server/inference/public";
import { database } from "../../src/server/infra/db/client";
import { inferenceTasks } from "../../src/server/infra/db/schema";
import {
  retireModelVersion,
  setCurrentVersion,
} from "../../src/server/models/registry";
import {
  annotationImage,
  modelDetail,
  unitWorkbench,
} from "../../src/server/queries/public";
import { observeImages } from "../../src/server/testing/experiments";
import { resultFor, storeTexts } from "../../src/server/testing/images";
import { seedDetectionResult } from "../../src/server/testing/inference";
import { singleClassVersion } from "../../src/server/testing/models";
import { TEST_RUNTIME } from "../../src/server/testing/workers";
import { expectNotFound, type RouteLoader } from "./loader";

test("an existing detection link and a pending review queue link still parse", () => {
  const search = ModelImageRoute.options.validateSearch as z.ZodType<{
    show?: "review" | "detection";
    queue?: "pending";
    version?: string;
  }>;
  expect(search.parse({ show: "detection" })).toEqual({ show: "detection" });
  expect(search.parse({ queue: "pending" })).toEqual({ queue: "pending" });
  expect(search.parse({ show: "original" })).toEqual({ show: undefined });
  expect(search.parse({ version: "candidate.v2", show: "detection" })).toEqual({
    version: "candidate.v2",
    show: "detection",
  });
  expect(search.parse({ version: "wrong/id" })).toEqual({ version: undefined });
  expect(search.parse({})).toEqual({});
});

test("the model image page rejects a malformed digest as not found", async () => {
  await expectNotFound(ModelImageRoute.options.loader as RouteLoader, {
    model: "seed-set",
    digest: "not-a-digest",
  });
});

test("a comparison image selects the requested model version and ignores unknown or foreign versions", async () => {
  const first = await singleClassVersion("image-version", "first");
  const next = await singleClassVersion(first.modelId, "next");
  const foreign = await singleClassVersion("foreign-preview", "first");
  const name = "image-version-preview",
    [digest] = await storeTexts([name]);
  const ref = { modelId: first.modelId, digest: digest! };
  for (const version of [first, next])
    await seedDetectionResult(
      { versionId: version.id, digest: ref.digest },
      await resultFor(version, name),
      { runtime: TEST_RUNTIME },
    );
  expect(await annotationImage({ ...ref, version: next.id })).toMatchObject({
    selectedVersionId: next.id,
    hasCurrentVersion: true,
    review: { detection: { producer: { modelVersionId: next.id } } },
  });
  for (const version of [undefined, foreign.id, "unknown"])
    expect(await annotationImage({ ...ref, version })).toMatchObject({
      selectedVersionId: null,
      review: { detection: { producer: { modelVersionId: first.id } } },
    });
});

test("sample controls follow membership while task return and queue steps follow the link", async () => {
  const version = await singleClassVersion("sample-review-navigation", "first");
  const model = version.modelId;
  const [digest] = await storeTexts(["queue-member"]);
  await addModelSamples({
    model,
    newTag: "Spring",
    images: [{ digest: digest!, filename: "spring.jpg" }],
  });
  const tags = await listModelTags(model);
  const view = await annotationImage({
    modelId: model,
    digest: digest!,
    queue: "pending",
  });
  expect(view).toMatchObject({
    corpus: {
      sample: {
        digest,
        split: "train",
        splitLocked: false,
        tags: [tags[0]!.id],
      },
      tags,
      steps: null,
    },
    queue: { position: { index: 1, total: 1 } },
  });
  const task = crypto.randomUUID();
  expect(imageReturnTarget(model, { task, queue: "pending" })).toMatchObject({
    to: "/models/$model",
    params: { model },
    search: { tab: "review", task },
  });
  expect(imageReturnTarget(model, { queue: "pending" }).search).toMatchObject({
    tab: "review",
  });
  expect(imageReturnTarget(model, { tag: tags[0]!.id })).toMatchObject({
    search: { tab: "samples", tag: tags[0]!.id },
  });
});

test("review opens the selected task, steps only through its images, and retains experiment provenance", async () => {
  const version = await singleClassVersion("task-navigation", "version");
  const { modelId } = version;
  const { experiment, observation, digests } = await observeImages(
    "Review trial",
    ["task-photo"],
    version,
  );
  const [first] = digests;
  const [second, unrelated] = await storeTexts([
    "task-day-two",
    "outside-task",
  ]);
  await addModelSamples({
    model: modelId,
    images: [{ digest: unrelated!, filename: "unrelated.jpg" }],
  });
  const task = await createChangeset(modelId, "Two days", "agent");
  const origin = (await annotationImage({ modelId, digest: first! }))!
    .provenance[0]!;
  await addModelSamples({
    model: modelId,
    images: [{ digest: first!, filename: "trial.jpg" }],
  });
  expect(await annotationImage({ modelId, digest: first! })).toMatchObject({
    corpus: { sample: { digest: first } },
    provenance: [
      {
        experiment: experiment.id,
        observation: observation.id,
        unit: origin.unit,
      },
    ],
  });
  const later = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-10",
    note: "",
  });
  await assignObservationImages({
    experiment: experiment.id,
    observation: later.id,
    images: [{ unit: origin.unit, digest: second!, filename: "second.jpg" }],
  });
  for (const digest of [first!, second!])
    await appendChanges(
      task.id,
      digest,
      null,
      [{ type: "flag", point: { x: 1, y: 1 } }],
      "agent",
    );
  await submitChangeset(task.id, "agent");

  const search = { tab: "review", task: task.id };
  expect(
    (ModelRoute.options.validateSearch as z.ZodType).parse(search),
  ).toEqual(search);
  expect(
    await modelDetail(modelId, "reviewer", undefined, "review", task.id),
  ).toMatchObject({
    aiReview: { pendingImages: 2 },
    tasks: [{ id: task.id }],
    task: { summary: { id: task.id } },
  });
  const order = [second!, first!]; // second.jpg precedes trial.jpg.
  const view = await annotationImage({
    modelId,
    digest: order[0]!,
    task: task.id,
  });
  expect(view).toMatchObject({
    queue: {
      next: order[1],
      nextPending: order[1],
      position: { index: 1, total: 2 },
    },
  });
  expect(view?.provenance[0]).toMatchObject({
    experiment: experiment.id,
    unit: origin.unit,
    observation: order[0] === first ? observation.id : later.id,
  });
  expect(
    await annotationImage({ modelId, digest: unrelated!, task: task.id }),
  ).toBeNull();
  expect(
    await unitWorkbench(
      { experiment: experiment.id, unit: origin.unit },
      { observation: observation.id, queue: "pending" },
    ),
  ).toMatchObject({
    pendingQueue: {
      position: { index: 1, total: 2 },
      nextPending: { unit: origin.unit, observation: later.id },
    },
  });
});

test("failed samples expose a retryable error, while retired versions never wait", async () => {
  const version = await singleClassVersion("failed-sample-view", "current");
  const model = version.modelId;
  const [digest] = await storeTexts(["failed-sample-view"]);
  const ref = { modelId: model, digest: digest! };
  await addModelSamples({
    model,
    images: [{ digest: ref.digest, filename: "retry.jpg" }],
  });
  const db = await database();
  const at = new Date();
  await db.insert(inferenceTasks).values({
    modelVersionId: version.id,
    imageId: ref.digest,
    status: "failed",
    createdAt: at,
    availableAt: at,
    finishedAt: at,
    error: "Could not read image",
  });
  const tab = () => modelDetail(model, "reader", undefined, "samples");
  expect((await tab())?.samples[0]?.inferenceStatus).toBe("failed");
  expect(await annotationImage(ref)).toMatchObject({
    waiting: false,
    failure: { versionId: version.id, error: "Could not read image" },
  });
  await retryInferenceTask({ versionId: version.id, digest: ref.digest });
  expect(await annotationImage(ref)).toMatchObject({
    waiting: true,
    failure: null,
  });
  const next = await singleClassVersion(model, "next");
  await setCurrentVersion({ model, version: next.id });
  await retireModelVersion({ model, version: version.id });
  expect(await tab()).toMatchObject({
    currentVersionId: next.id,
    samples: [{ inferenceStatus: null }],
  });
  expect(await annotationImage({ ...ref, version: version.id })).toMatchObject({
    waiting: false,
    failure: null,
    selectedVersionId: version.id,
  });
});
