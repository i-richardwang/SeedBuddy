import { afterAll, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";

import { instancesFromDetection } from "../../domain/annotation/detection";
import { coverageWindow } from "../../domain/images/coverage";
import { STANDARD_RECIPE } from "../../domain/training/recipes";
import type { TrainingWorkerOverview } from "../../domain/workers/read-model";
import {
  cancelAnnotationRun,
  createAnnotationRun,
} from "../annotation-runs/public";
import { storeAnnotation } from "../annotations/documents";
import {
  addModelSamples,
  createModelTag,
  setSampleSplit,
} from "../corpus/public";
import { recordCultureEvents } from "../experiments/public";
import { database } from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";
import { createModel } from "../models/public";
import { readAnnotationReading } from "../readings/public";
import { signInAs } from "../testing/auth";
import { observeSamples } from "../testing/corpus";
import { observeImages, unitsOf } from "../testing/experiments";
import {
  analyzedWithDish,
  FIXTURE_COVERAGE,
  FIXTURE_EDGE,
  imageDigest,
  resultFor,
  storeTexts,
} from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { singleClassVersion } from "../testing/models";
import { readAnnotation } from "../testing/records";
import {
  recordTestHeartbeat,
  TEST_HARDWARE,
  testHeartbeat,
  ULTRALYTICS_RUNTIME,
} from "../testing/workers";
import {
  claimTrainingRun,
  createTrainingRun,
  failTrainingRun,
} from "../training/runs";
import { scopedTrainingCounts } from "./list-model-overviews";
import { modelDetail } from "./model-detail";

const account = (await signInAs("member")).user.id;

// Future test clock so workers heartbeating at real wall-clock time appear offline.
const HEARTBEAT_AT = new Date(Date.now() + 24 * 60 * 60 * 1000);
const OVERVIEW_AT = new Date(HEARTBEAT_AT.getTime() + 10_000);

afterAll(async () => {
  // Sessions seen a day ahead would look online to every later test sharing PGlite.
  await (
    await database()
  )
    .delete(workerSessions)
    .where(
      inArray(workerSessions.workerId, ["overview-worker", "overview-trainer"]),
    );
});

test("the overview derives review progress and training readiness", async () => {
  const at = OVERVIEW_AT;
  const { version, tag } = await observeSamples(
    "overview",
    ["ov-a", "ov-b", "ov-c"],
    await singleClassVersion("overview-detector", "first"),
  );
  const worker = await recordTestHeartbeat(
    testHeartbeat("overview-worker"),
    HEARTBEAT_AT,
  );
  for (const name of ["ov-a", "ov-b"]) {
    const digest = await imageDigest(name);
    const result = await resultFor(version, name);
    await seedDetectionResult(
      { versionId: version.id, digest },
      result,
      worker,
    );
    await storeAnnotation(
      { digest, modelId: version.modelId },
      instancesFromDetection(result),
      null,
      "reviewer",
      { kind: "save", complete: true },
    );
  }

  let overview = await modelDetail(version.modelId, account, at);
  if (!overview) throw new Error("missing overview");
  await setSampleSplit({
    model: version.modelId,
    digest: await imageDigest("ov-a"),
    split: "train",
  });
  await setSampleSplit({
    model: version.modelId,
    digest: await imageDigest("ov-c"),
    split: "train",
  });
  await setSampleSplit({
    model: version.modelId,
    digest: await imageDigest("ov-b"),
    split: "val",
  });
  const samples = () => modelDetail(version.modelId, account, at, "samples");
  const samplesTab = await samples();
  expect(samplesTab).toMatchObject({
    tab: "samples",
    records: { samples: 3 },
    confirmed: 2,
    confirmedTrain: 1,
    validation: 1,
    reviewedSinceLastRun: 2,
  });
  expect(overview).not.toHaveProperty("samples");
  expect(samplesTab).not.toHaveProperty("training");
  expect(overview.model.id).toBe(version.modelId);
  expect(overview.confirmed).toBe(2);
  expect(samplesTab!.samples.map((image) => image.detectionCount)).toEqual([
    0,
    0,
    null,
  ]);
  expect(overview.training).toMatchObject({
    active: null,
  });
  const online = (workers: TrainingWorkerOverview[]) =>
    workers.filter((worker) => worker.online);
  expect(online(overview.training.workers)).toEqual([
    {
      workerId: "overview-worker",
      online: true,
      personal: false,
      hardware: TEST_HARDWARE,
    },
  ]);

  const run = await createTrainingRun(
    version.modelId,
    { recipe: STANDARD_RECIPE, targetWorkerId: null, tagIds: [tag.id] },
    account,
  );
  overview = await modelDetail(version.modelId, account, at);
  expect(overview?.training.active?.id).toBe(run.id);
  expect((await samples())?.reviewedSinceLastRun).toBe(0);
  const owner = await recordTestHeartbeat(
    {
      ...testHeartbeat("overview-trainer"),
      runtime: ULTRALYTICS_RUNTIME,
    },
    HEARTBEAT_AT,
  );
  expect((await claimTrainingRun(owner))?.id).toBe(run.id);
  await failTrainingRun(run.id, "stopped", { ...owner, attempt: 1 });
  overview = await modelDetail(version.modelId, account, at);
  expect(overview?.training.active).toBeNull();
  expect(online(overview?.training.workers ?? [])).toEqual([
    {
      workerId: "overview-trainer",
      online: true,
      personal: false,
      hardware: TEST_HARDWARE,
    },
    {
      workerId: "overview-worker",
      online: true,
      personal: false,
      hardware: TEST_HARDWARE,
    },
  ]);

  const a = { digest: await imageDigest("ov-a"), modelId: version.modelId };
  const annotation = await readAnnotation(a);
  if (!annotation) throw new Error("missing annotation");
  await storeAnnotation(
    a,
    annotation.instances,
    (await readAnnotationReading(a)).revisionId,
  );
  expect((await samples())?.reviewedSinceLastRun).toBe(0);
  await storeAnnotation(
    a,
    [
      {
        id: "added",
        class: "ungerminated",
        bbox: { x: 0, y: 0, width: 1, height: 1 },
      },
    ],
    (await readAnnotationReading(a)).revisionId,
  );
  expect((await samples())?.reviewedSinceLastRun).toBe(0);
  await storeAnnotation(
    { digest: await imageDigest("ov-c"), modelId: version.modelId },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect((await samples())?.reviewedSinceLastRun).toBe(1);

  expect(
    (await modelDetail(version.modelId, account, at))?.runs.map(
      ({ run }) => run.id,
    ),
  ).toEqual([run.id, `${version.id}.run`]);

  const model = await modelDetail(version.modelId, account);
  expect(model?.versions.map((item) => item.version.id)).toContain(version.id);
  expect(model?.tags.map((item) => item.name)).toContain("overview");
  expect(
    model?.runs.find((summary) => summary.run.id === run.id),
  ).toMatchObject({ kind: "managed", scopeLabel: "overview" });
});

test("the overview is absent for an unknown model", async () => {
  expect(await modelDetail("nowhere", account)).toBeNull();
});

test("review links a running observation image and fences cancellation against a replacement run", async () => {
  const { version, digests } = await observeImages("review-running", [
    "active-observation",
  ]);
  const ref = { modelId: version.modelId, digest: digests[0]! };
  const start = () => createAnnotationRun({ ref, input: null, scope: null });
  const review = async () =>
    (await modelDetail(
      ref.modelId,
      account,
      undefined,
      "review",
    ))!.activeRuns.filter((r) => r.digest === ref.digest);
  const first = await start();
  expect(await review()).toEqual([
    {
      id: first.id,
      digest: ref.digest,
      filename: "active-observation.jpg",
      updatedAt: expect.any(String),
      ...first.progress,
    },
  ]);
  await cancelAnnotationRun(ref, first.id);
  const replacement = await start();
  await expect(cancelAnnotationRun(ref, first.id)).rejects.toThrow();
  expect((await review())[0]?.id).toBe(replacement.id);
  await cancelAnnotationRun(ref, replacement.id);
  expect(await review()).toEqual([]);
});

test("samples tab keeps a normally harvested experiment eligible for import", async () => {
  const version = await singleClassVersion("harvest-picker", "v1");
  const observed = await observeImages(
    "Harvested trial",
    ["harvested-day-photo"],
    version,
  );
  const units = await unitsOf(observed.experiment.id);
  await recordCultureEvents({
    experiment: observed.experiment.id,
    observation: observed.observation.id,
    units: [units.get("Test-1")!],
    type: "harvested",
  });
  const tab = await modelDetail(version.modelId, account, undefined, "samples");
  expect(tab?.experiments.map((item) => item.id)).toContain(
    observed.experiment.id,
  );
});

test("the preview uses confirmed training frames in the tag scope and model area", async () => {
  const [train, val, unconfirmed] = await storeTexts([
    "profile-train",
    "profile-val",
    "profile-unconfirmed",
  ]);
  await analyzedWithDish(train!);
  for (const area of ["dish", "image"] as const) {
    const { id: model } = await createModel({
      id: `training-profile-${area}`,
      name: area,
      classes: ["seed"],
      area,
    });
    const tag = await createModelTag({ model, tagName: "Training subset" });
    await addModelSamples({
      model,
      tagIds: [tag.id],
      images: [train!, val!, unconfirmed!].map((digest) => ({
        digest,
        filename: digest,
      })),
    });
    for (const [digest, split] of [
      [train!, "train"],
      [val!, "val"],
      [unconfirmed!, "train"],
    ] as const) {
      await setSampleSplit({ model, digest, split });
      if (digest !== unconfirmed)
        await storeAnnotation(
          { modelId: model, digest },
          [],
          null,
          "reviewer",
          { kind: "save", complete: true },
        );
    }
    const edge =
      area === "dish"
        ? coverageWindow(FIXTURE_COVERAGE, {
            width: FIXTURE_EDGE,
            height: FIXTURE_EDGE,
          }).width
        : FIXTURE_EDGE;
    expect(await scopedTrainingCounts(model, [tag.id])).toMatchObject({
      confirmedTrain: 1,
      validation: 1,
      medianFrameLongEdge: edge,
    });
    expect((await modelDetail(model, account))?.medianFrameLongEdge).toBe(edge);
    expect(
      (await scopedTrainingCounts(model, [crypto.randomUUID()]))
        .medianFrameLongEdge,
    ).toBeNull();
  }
});
