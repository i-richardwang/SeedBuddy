import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { TRAINING_ARTIFACT_PART_BYTES } from "../../domain/training/artifact";
import { TrainingRunNotFoundError } from "../../domain/training/errors";
import type { TrainingRun } from "../../domain/training/schema";
import {
  WorkerOwnerConflictError,
  WorkerSessionConflictError,
} from "../../domain/workers/errors";
import { WORKER_SESSION_LEASE_SECONDS } from "../../domain/workers/presence";
import { storeAnnotation } from "../annotations/public";
import { setModelSampleSource } from "../corpus/public";
import { createObservation } from "../experiments/observations";
import { imageBlobKey } from "../images/keys";
import { markImageUnclear } from "../images/public";
import { requireBlob } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import { workerSessions } from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { openModelWeights } from "../models/publication";
import { readModelVersion } from "../models/registry";
import { readTrainingHistory } from "../queries/public";
import { signInAs } from "../testing/auth";
import { reviewedCorpus as reviewed } from "../testing/corpus";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitsOf,
} from "../testing/experiments";
import { imageDigest } from "../testing/images";
import { completionFrom, trainingBundle } from "../testing/model-bundle";
import { singleClassVersion } from "../testing/models";
import { recordTestHeartbeat } from "../testing/workers";
import { enrollWorker, removeWorker } from "../workers/public";
import {
  readTrainingArtifactParts,
  saveTrainingArtifactPart,
} from "./artifacts";
import { listTrainingAttempts } from "./attempts";
import { collectTrainingArtifactParts } from "./collection";
import { controlTrainingRun } from "./control";
import { artifactPartKey } from "./keys";
import { completeTrainingRun as publishTrainingBundle } from "./publication";
import {
  activeTrainingRun,
  claimTrainingRun,
  createTrainingRun,
  enterTrainingPhase,
  failTrainingRun,
  recordTrainingEpoch,
} from "./runs";
import { readTrainingRun } from "./runs-access";
import { readTrainingSnapshot } from "./snapshots";

async function completeTrainingRun(
  runId: string,
  weights: Uint8Array,
  owner: Parameters<typeof publishTrainingBundle>[2],
  publication: Parameters<typeof trainingBundle>[1],
) {
  const run = await readTrainingRun(runId, await database());
  const snapshot = await readTrainingSnapshot(
    run!.snapshotId,
    await database(),
  );
  const bundle = trainingBundle(
    weights,
    publication,
    snapshot!.classes,
    snapshot!.id,
  );
  if (run!.state.status !== "succeeded") {
    for (
      let offset = 0, part = 0;
      offset < weights.length;
      offset += TRAINING_ARTIFACT_PART_BYTES, part++
    ) {
      const chunk = weights.subarray(
        offset,
        offset + TRAINING_ARTIFACT_PART_BYTES,
      );
      await saveTrainingArtifactPart(
        runId,
        {
          upload: bundle.weights,
          part,
          digest: contentDigest(chunk),
          bytes: chunk,
        },
        owner,
      );
    }
  }
  return publishTrainingBundle(runId, completionFrom(bundle), owner);
}

import {
  CONTENTS,
  epochReport,
  owner,
  publication,
  recipe,
  trainer,
  trainerHolds,
  trainingModel,
} from "../testing/training";
import { trainingHeartbeat } from "../testing/workers";

const account = (await signInAs("member")).user.id;

test("a model has at most one active training run", async () => {
  const modelId = await trainingModel("exclusive-run");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  expect((await activeTrainingRun(run.modelId, await database()))?.id).toBe(
    run.id,
  );
  await expect(
    createTrainingRun(modelId, { recipe, targetWorkerId: null }, account),
  ).rejects.toThrow(/still active/);
  const trainerOwner = await trainer("exclusive-trainer");
  expect((await claimTrainingRun(trainerOwner))?.id).toBe(run.id);
  await expect(
    createTrainingRun(modelId, { recipe, targetWorkerId: null }, account),
  ).rejects.toThrow(/still active/);
  await failTrainingRun(run.id, "stopped", trainerOwner);
  expect(await activeTrainingRun(run.modelId, await database())).toBeNull();
  const next = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  expect(next.id).not.toBe(run.id);
  expect((await claimTrainingRun(trainerOwner))?.id).toBe(next.id);
  await failTrainingRun(next.id, "stopped", trainerOwner);
});

test("a run trains on the photographs its experiments confirmed since the last sync", async () => {
  const version = await singleClassVersion("syncing-run", "training-v1");
  const { digests } = await reviewed("syncing-run-samples", CONTENTS, version);
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Syncing run",
    inoculatedOn: INOCULATED,
  });
  await setModelSampleSource({
    model: version.modelId,
    experiment: experiment.id,
    enabled: true,
  });
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(
    experiment.id,
    observation.id,
    await unitsOf(experiment.id),
    { "A-1": "syncing-run-new" },
  );
  const digest = await imageDigest("syncing-run-new");
  await storeAnnotation(
    { modelId: version.modelId, digest },
    [],
    null,
    account,
    { kind: "save", complete: true },
  );
  const run = await createTrainingRun(
    version.modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  const snapshot = await readTrainingSnapshot(run.snapshotId, await database());
  expect(snapshot!.images.map((image) => image.digest).sort()).toEqual(
    [...digests, digest].sort(),
  );
  await controlTrainingRun(
    version.modelId,
    run.id,
    run.attempt,
    { action: "cancel" },
    account,
  );
});

test("concurrent claims lease a run to exactly one worker", async () => {
  const modelId = await trainingModel("contended-run");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  const workers = ["contender-1", "contender-2", "contender-3"];
  const owners = await Promise.all(workers.map((name) => trainer(name)));
  const claims = await Promise.all(
    owners.map((worker) => claimTrainingRun(worker)),
  );
  const winners = claims.filter((claimed) => claimed?.id === run.id);
  expect(winners).toHaveLength(1);
  expect(claims.filter((claimed) => claimed === null)).toHaveLength(2);
  const winner = winners[0];
  if (winner?.state.status !== "running") throw new Error("no lease");
  await failTrainingRun(run.id, "stopped", {
    workerId: winner.state.workerId,
    sessionId: winner.state.sessionId,
    attempt: winner.attempt,
  });
});

test("a training run owns an immutable self-contained snapshot", async () => {
  const modelId = await trainingModel("snapshot-contract");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await trainer("snapshot-trainer");
  const claimed = await claimTrainingRun(owner("snapshot-trainer"));
  expect(claimed?.id).toBe(run.id);
  expect(await claimTrainingRun(owner("snapshot-trainer"))).toEqual(claimed);
  if (!claimed) throw new Error("run was not claimed");

  const snapshot = await readTrainingSnapshot(
    claimed.snapshotId,
    await database(),
  );
  if (!snapshot) throw new Error("missing snapshot");
  expect(snapshot.images.map((image) => image.digest)).toEqual(
    (await Promise.all(CONTENTS.map(imageDigest))).sort(),
  );
  expect(new Set(snapshot.images.map((image) => image.split))).toEqual(
    new Set(["train", "val"]),
  );
  for (const image of snapshot.images) {
    expect(contentDigest(await requireBlob(imageBlobKey(image.digest)))).toBe(
      image.digest,
    );
    expect(image.annotation.image.digest).toBe(image.digest);
  }
  expect(await trainerHolds(run.id, owner("another-trainer"))).toBe(false);
  await failTrainingRun(run.id, "stopped", owner("snapshot-trainer"));
});

test("a snapshot takes an unclear photograph like any other", async () => {
  const contents = ["clear-image", "fogged-image"];
  const {
    version: { modelId },
  } = await reviewed(
    "unclear-snapshot",
    contents,
    await singleClassVersion("training-detector", "training-v1"),
  );
  const [clear, fogged] = await Promise.all(contents.map(imageDigest));
  await markImageUnclear({ digest: fogged! });

  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await trainer("unclear-trainer");
  const claimed = await claimTrainingRun(owner("unclear-trainer"));
  if (!claimed) throw new Error("run was not claimed");
  const snapshot = await readTrainingSnapshot(
    claimed.snapshotId,
    await database(),
  );
  expect(snapshot?.images.map((image) => image.digest)).toEqual(
    [clear!, fogged!].sort(),
  );
  await failTrainingRun(run.id, "stopped", owner("unclear-trainer"));
});

test("publication registers one immutable version per training run", async () => {
  const modelId = await trainingModel("publish-contract");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await trainer("publisher");
  expect((await claimTrainingRun(owner("publisher")))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", owner("publisher"));
  await enterTrainingPhase(run.id, "validating", owner("publisher"));

  const weights = new TextEncoder().encode("trained-weights");
  const completed = await completeTrainingRun(
    run.id,
    weights,
    owner("publisher"),
    publication,
  );
  const repeated = await completeTrainingRun(
    run.id,
    weights,
    owner("publisher"),
    publication,
  );
  expect(completed).toEqual(repeated);
  await expect(
    completeTrainingRun(run.id, weights, owner("publisher"), {
      ...publication,
      inference: { ...publication.inference, confidence: 0.7 },
    }),
  ).rejects.toThrow(/different contents/);
  await expect(
    completeTrainingRun(
      run.id,
      new TextEncoder().encode("different-weights"),
      owner("publisher"),
      publication,
    ),
  ).rejects.toThrow(/different contents/);
  expect(completed.state.status).toBe("succeeded");
  if (completed.state.status !== "succeeded") throw new Error("not succeeded");

  const version = await readModelVersion(
    completed.state.modelVersionId,
    await database(),
  );
  expect(version?.id).not.toBe(run.id);
  expect(version?.source).toEqual({
    kind: "training_run",
    trainingRunId: run.id,
    trainingAttempt: completed.attempt,
    snapshotId: run.snapshotId,
  });
  expect(version?.artifact?.kind).toBe("ultralytics");
  if (version?.source.kind !== "training_run" || !version.artifact) {
    throw new Error("missing ultralytics version");
  }
  expect(modelId).toBe(version.modelId);
  expect(
    new TextDecoder().decode(
      await new Response(
        (await openModelWeights(version.id)).stream,
      ).arrayBuffer(),
    ),
  ).toBe("trained-weights");
});

test("epochs carry the run's progress and a reclaimed attempt draws its own curve", async () => {
  const modelId = await trainingModel("epoch-history");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await trainer("epoch-trainer");
  await trainer("epoch-successor");
  const start = new Date();
  expect((await claimTrainingRun(owner("epoch-trainer"), start))?.id).toBe(
    run.id,
  );
  await expect(
    recordTrainingEpoch(run.id, epochReport(1), owner("epoch-trainer"), start),
  ).rejects.toThrow(/while preparing/);
  await enterTrainingPhase(run.id, "training", owner("epoch-trainer"), start);

  const first = await recordTrainingEpoch(
    run.id,
    epochReport(1),
    owner("epoch-trainer"),
    start,
  );
  expect(first.state).toMatchObject({ status: "running", phase: "training" });
  if (first.state.status !== "running") throw new Error("not running");
  expect(first.state.progress).toBeCloseTo(0.05 + 0.85 / 3);
  await recordTrainingEpoch(
    run.id,
    epochReport(2),
    owner("epoch-trainer"),
    start,
  );
  await expect(
    recordTrainingEpoch(
      run.id,
      { ...epochReport(2), fitness: 0.5 },
      owner("epoch-trainer"),
      start,
    ),
  ).rejects.toThrow(/Conflicting fitness/);
  expect(await trainerHolds(run.id, owner("epoch-trainer"), start)).toBe(true);
  const repeatedEarlier = await recordTrainingEpoch(
    run.id,
    epochReport(1),
    owner("epoch-trainer"),
    start,
  );
  if (repeatedEarlier.state.status !== "running")
    throw new Error("not running");
  expect(repeatedEarlier.state.progress).toBeCloseTo(0.05 + (0.85 * 2) / 3);
  await expect(
    recordTrainingEpoch(run.id, epochReport(4), owner("epoch-trainer"), start),
  ).rejects.toThrow(/has 3 epochs/);
  await expect(
    recordTrainingEpoch(
      run.id,
      epochReport(3),
      owner("epoch-trainer", undefined, 2),
      start,
    ),
  ).rejects.toThrow(/not owned/);

  const expired = new Date(start.getTime() + 10 * 60 * 1000);
  expect(await trainerHolds(run.id, owner("epoch-trainer"), expired)).toBe(
    false,
  );
  expect(
    (await claimTrainingRun(owner("epoch-trainer", undefined, 2), expired))?.id,
  ).toBe(run.id);
  await enterTrainingPhase(
    run.id,
    "training",
    owner("epoch-trainer", undefined, 2),
    expired,
  );
  await recordTrainingEpoch(
    run.id,
    epochReport(1),
    owner("epoch-trainer", undefined, 2),
    expired,
  );

  const history = (await readTrainingHistory({ runId: run.id }))!.epochs;
  expect(history.map(({ epoch, fitness }) => [epoch, fitness])).toEqual([
    [1, 0.12],
  ]);
  expect(history[0]).toMatchObject({
    train: { box: 1.5, classification: 2, regression: 1 },
    val: { box: 1.6, classification: 2.1, regression: 1.1 },
    map50: 0.3,
    learningRate: 0.001,
  });
  const validating = await enterTrainingPhase(
    run.id,
    "validating",
    owner("epoch-trainer", undefined, 2),
    expired,
  );
  expect(validating.state).toMatchObject({
    status: "running",
    phase: "validating",
    progress: 0.9,
  });
  await expect(
    enterTrainingPhase(
      run.id,
      "training",
      owner("epoch-trainer", undefined, 2),
      expired,
    ),
  ).rejects.toThrow(/cannot move/);
  await expect(
    recordTrainingEpoch(
      run.id,
      epochReport(2),
      owner("epoch-trainer", undefined, 2),
      expired,
    ),
  ).rejects.toThrow(/while validating/);
  await failTrainingRun(
    run.id,
    "stopped",
    owner("epoch-trainer", undefined, 2),
  );
});

test("an expired attempt cannot report after the same worker reclaims its run", async () => {
  const modelId = await trainingModel("missing-lease");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await trainer("slow-trainer");
  await trainer("fast-trainer");
  const start = new Date();
  expect((await claimTrainingRun(owner("slow-trainer"), start))?.id).toBe(
    run.id,
  );
  const expired = new Date(start.getTime() + 10 * 60 * 1000);
  await expect(
    claimTrainingRun(owner("slow-trainer"), expired),
  ).rejects.toBeInstanceOf(WorkerSessionConflictError);
  await trainer("fast-trainer", expired);
  await trainer("slow-trainer", expired);
  expect(await claimTrainingRun(owner("fast-trainer"), expired)).toBeNull();
  expect(
    (await claimTrainingRun(owner("slow-trainer", undefined, 2), expired))?.id,
  ).toBe(run.id);
  expect(await trainerHolds(run.id, owner("slow-trainer"), expired)).toBe(
    false,
  );
  await expect(
    failTrainingRun(run.id, "late", owner("slow-trainer")),
  ).rejects.toThrow(/not owned/);
  await failTrainingRun(run.id, "stopped", owner("slow-trainer", undefined, 2));
});

test("a restarted worker reclaims its run as a new fenced attempt", async () => {
  const modelId = await trainingModel("restarted-worker");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  const oldSession = owner("restarting-trainer", "session-old");
  const newSession = {
    ...owner("restarting-trainer", "session-new"),
    attempt: 2,
  };
  const started = new Date();
  await recordTestHeartbeat(trainingHeartbeat(oldSession, started), started);
  expect((await claimTrainingRun(oldSession, started))?.attempt).toBe(1);

  const restarted = new Date(started.getTime() + 1_000);
  await recordTestHeartbeat(
    trainingHeartbeat(newSession, restarted),
    restarted,
  );
  await expect(
    enterTrainingPhase(run.id, "training", oldSession, restarted),
  ).rejects.toThrow(/not owned/);
  const reclaimed = await claimTrainingRun(newSession, restarted);
  expect(reclaimed).toMatchObject({
    id: run.id,
    attempt: 2,
    state: { status: "running", phase: "preparing" },
  });
  await expect(
    recordTestHeartbeat(trainingHeartbeat(oldSession, started), restarted),
  ).rejects.toThrow(/newer active session/);
  await failTrainingRun(run.id, "stopped", newSession);
});

test("a removed worker requires explicit restart before its run can move", async () => {
  const modelId = await trainingModel("removed-worker");
  await trainer("removed-trainer");
  await trainer("remaining-trainer");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: "removed-trainer" },
    account,
  );
  const at = new Date();
  expect((await claimTrainingRun(owner("removed-trainer"), at))?.id).toBe(
    run.id,
  );
  await removeWorker("removed-trainer");
  expect(await claimTrainingRun(owner("remaining-trainer"), at)).toBeNull();
  await controlTrainingRun(modelId, run.id, 1, { action: "pause" }, account);
  await expect(
    controlTrainingRun(
      modelId,
      run.id,
      1,
      { action: "resume", targetWorkerId: null, restart: false },
      account,
    ),
  ).rejects.toThrow(/Unknown worker/);
  await controlTrainingRun(
    modelId,
    run.id,
    1,
    {
      action: "resume",
      targetWorkerId: "remaining-trainer",
      restart: true,
    },
    account,
  );
  expect(
    await claimTrainingRun(owner("remaining-trainer", undefined, 2), at),
  ).toMatchObject({
    id: run.id,
    attempt: 2,
  });
  await failTrainingRun(
    run.id,
    "stopped",
    owner("remaining-trainer", undefined, 2),
  );
});

test("pause releases the model and fences the previous attempt even on the same worker session", async () => {
  const modelId = await trainingModel("controlled-training");
  const a = await trainer("controlled-a");
  const b = await trainer("controlled-b");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: a.workerId },
    account,
  );
  expect(await claimTrainingRun(b)).toBeNull();
  expect((await claimTrainingRun(a))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", a);
  await recordTrainingEpoch(run.id, epochReport(1), a);
  const before = await readTrainingRun(run.id, await database());
  expect(await trainerHolds(run.id, a)).toBe(true);
  expect(
    (await readTrainingRun(run.id, await database()))?.lastProgressAt,
  ).toBe(before?.lastProgressAt);
  const otherModelId = await trainingModel("other-controlled-training");
  await expect(
    controlTrainingRun(otherModelId, run.id, 1, { action: "pause" }, account),
  ).rejects.toThrow(/not found/);
  expect((await readTrainingRun(run.id, await database()))?.state.status).toBe(
    "running",
  );
  await controlTrainingRun(modelId, run.id, 1, { action: "pause" }, account);
  expect(await trainerHolds(run.id, a)).toBe(false);
  expect(await activeTrainingRun(run.modelId, await database())).toBeNull();
  expect(await claimTrainingRun(b)).toBeNull();
  await expect(recordTrainingEpoch(run.id, epochReport(2), a)).rejects.toThrow(
    /not owned/,
  );
  await controlTrainingRun(
    modelId,
    run.id,
    1,
    {
      action: "resume",
      targetWorkerId: a.workerId,
      restart: false,
    },
    account,
  );
  expect((await claimTrainingRun(a))?.attempt).toBe(2);
  expect(await trainerHolds(run.id, a)).toBe(false);
  expect(await trainerHolds(run.id, { ...a, attempt: 2 })).toBe(true);
  await expect(failTrainingRun(run.id, "late failure", a)).rejects.toThrow(
    /not owned/,
  );
  await expect(
    completeTrainingRun(run.id, new Uint8Array([1]), a, publication),
  ).rejects.toThrow(/not owned/);
  await expect(
    controlTrainingRun(modelId, run.id, 1, { action: "cancel" }, account),
  ).rejects.toThrow(/refresh/);
  await controlTrainingRun(modelId, run.id, 2, { action: "cancel" }, account);
  expect(await listTrainingAttempts(run.id, await database())).toMatchObject([
    { attempt: 2, workerId: a.workerId, outcome: "cancelled" },
    { attempt: 1, workerId: a.workerId, outcome: "paused" },
  ]);
  await expect(
    controlTrainingRun(
      modelId,
      run.id,
      2,
      {
        action: "resume",
        targetWorkerId: null,
        restart: false,
      },
      account,
    ),
  ).rejects.toThrow(/Only paused or failed/);
});

test("local progress pins resume to its worker, while explicit restart can move", async () => {
  const modelId = await trainingModel("local-training");
  const a = await trainer("local-a");
  const b = await trainer("local-b");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await claimTrainingRun(a);
  await enterTrainingPhase(run.id, "training", a);
  const reported = await recordTrainingEpoch(run.id, epochReport(1), a);
  expect(reported.checkpoint).toEqual({
    attempt: 1,
    epoch: 1,
    workerId: a.workerId,
  });
  await controlTrainingRun(modelId, run.id, 1, { action: "pause" }, account);
  await expect(
    controlTrainingRun(
      modelId,
      run.id,
      1,
      {
        action: "resume",
        targetWorkerId: b.workerId,
        restart: false,
      },
      account,
    ),
  ).rejects.toThrow(/original worker/);
  await controlTrainingRun(
    modelId,
    run.id,
    1,
    {
      action: "resume",
      targetWorkerId: null,
      restart: false,
    },
    account,
  );
  expect(await claimTrainingRun(b)).toBeNull();
  const resumed = await claimTrainingRun(a);
  expect(resumed?.attempt).toBe(2);
  expect(resumed?.checkpoint).toEqual(reported.checkpoint);
  await controlTrainingRun(modelId, run.id, 2, { action: "pause" }, account);
  await controlTrainingRun(
    modelId,
    run.id,
    2,
    {
      action: "resume",
      targetWorkerId: b.workerId,
      restart: true,
    },
    account,
  );
  const restarted = await claimTrainingRun(b);
  expect(restarted?.checkpoint).toBeNull();
  expect(restarted?.state.status).toBe("running");
  await controlTrainingRun(modelId, run.id, 3, { action: "cancel" }, account);
});

test("a personal worker trains only the runs its owner sends it", async () => {
  const modelId = await trainingModel("personal-training");
  const { user: laptopOwner } = await signInAs("member");
  const { user: other } = await signInAs("member");
  await enrollWorker("personal-laptop", laptopOwner.id);
  const laptop = await trainer("personal-laptop");
  const shared = await trainer("personal-shared");

  const unaddressed = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  expect(await claimTrainingRun(laptop)).toBeNull();
  expect((await claimTrainingRun(shared))?.id).toBe(unaddressed.id);
  await controlTrainingRun(
    modelId,
    unaddressed.id,
    1,
    { action: "cancel" },
    account,
  );

  await expect(
    createTrainingRun(
      modelId,
      { recipe, targetWorkerId: laptop.workerId },
      other.id,
    ),
  ).rejects.toBeInstanceOf(WorkerOwnerConflictError);
  const sent = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: laptop.workerId },
    laptopOwner.id,
  );
  expect(await claimTrainingRun(shared)).toBeNull();
  expect((await claimTrainingRun(laptop))?.id).toBe(sent.id);

  await controlTrainingRun(
    modelId,
    sent.id,
    1,
    { action: "pause" },
    laptopOwner.id,
  );
  const resume = { action: "resume", targetWorkerId: null } as const;
  await expect(
    controlTrainingRun(
      modelId,
      sent.id,
      1,
      { ...resume, restart: false },
      other.id,
    ),
  ).rejects.toBeInstanceOf(WorkerOwnerConflictError);
  await controlTrainingRun(
    modelId,
    sent.id,
    1,
    { ...resume, restart: false },
    laptopOwner.id,
  );
  expect((await claimTrainingRun(laptop))?.attempt).toBe(2);

  await controlTrainingRun(
    modelId,
    sent.id,
    2,
    { action: "pause" },
    laptopOwner.id,
  );
  await controlTrainingRun(
    modelId,
    sent.id,
    2,
    { ...resume, restart: true },
    other.id,
  );
  expect(await claimTrainingRun(laptop)).toBeNull();
  expect((await claimTrainingRun(shared))?.id).toBe(sent.id);
  await controlTrainingRun(modelId, sent.id, 3, { action: "cancel" }, other.id);
});

test("a run sent to a worker stays with its sender when the worker's name changes hands", async () => {
  const { user: first } = await signInAs("member");
  const { user: second } = await signInAs("member");
  const modelId = await trainingModel("handed-over");
  const cancel = (run: TrainingRun, sender: string) =>
    controlTrainingRun(
      modelId,
      run.id,
      run.attempt,
      { action: "cancel" },
      sender,
    );

  for (const [name, owner] of [
    ["handed-bench", null],
    ["handed-laptop", first.id],
  ] as const) {
    await enrollWorker(name, owner);
    await trainer(name);
    const run = await createTrainingRun(
      modelId,
      { recipe, targetWorkerId: name },
      first.id,
    );
    await removeWorker(name);
    await enrollWorker(name, second.id);
    expect(await claimTrainingRun(await trainer(name))).toBeNull();
    await cancel(run, first.id);
  }

  const sent = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: "handed-laptop" },
    second.id,
  );
  const claimed = await claimTrainingRun(await trainer("handed-laptop"));
  expect(claimed?.id).toBe(sent.id);
  if (claimed) await cancel(claimed, second.id);
});

test("final artifact parts verify size and integrity before assembly and expire with the attempt", async () => {
  const modelId = await trainingModel("artifact-parts");
  const a = await trainer("artifact-parts-a");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: a.workerId },
    account,
  );
  await claimTrainingRun(a);
  const bytes = new Uint8Array(TRAINING_ARTIFACT_PART_BYTES + 3).fill(42);
  const upload = { bytes: bytes.length, digest: contentDigest(bytes) };
  const first = bytes.subarray(0, TRAINING_ARTIFACT_PART_BYTES);
  const last = bytes.subarray(TRAINING_ARTIFACT_PART_BYTES);
  const put = (
    part: number,
    chunk: Uint8Array,
    digest = contentDigest(chunk),
  ) =>
    saveTrainingArtifactPart(run.id, { upload, part, digest, bytes: chunk }, a);
  await expect(put(0, first, "0".repeat(64))).rejects.toThrow(/digest/);
  await put(0, first);
  await put(0, first);
  await expect(put(0, new Uint8Array(first.length).fill(43))).rejects.toThrow(
    /different contents/,
  );
  await expect(readTrainingArtifactParts(run.id, upload, a)).rejects.toThrow(
    /missing/,
  );
  await put(1, last);
  expect(await readTrainingArtifactParts(run.id, upload, a)).toEqual(bytes);
  expect(await collectTrainingArtifactParts()).not.toContain(
    artifactPartKey(run.id, 1, upload, 0),
  );
  await controlTrainingRun(modelId, run.id, 1, { action: "pause" }, account);
  await expect(put(1, last)).rejects.toThrow(/not owned/);
  expect(await collectTrainingArtifactParts()).toContain(
    artifactPartKey(run.id, 1, upload, 0),
  );
});

test("a lapsed session can neither recover its run nor publish it", async () => {
  const modelId = await trainingModel("expired-authority");
  const lapsed = new Date(Date.now() - 6 * 60_000);
  const a = await trainer("expired-authority-worker", lapsed);
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await claimTrainingRun(a, lapsed);
  const publish = () =>
    completeTrainingRun(run.id, new Uint8Array([1]), a, publication);
  await expect(publish()).rejects.toThrow(/not owned/);
  expect(await trainerHolds(run.id, a)).toBe(false);
  await expect(publish()).rejects.toThrow(/not owned/);
  await controlTrainingRun(modelId, run.id, 1, { action: "cancel" }, account);
});

test("pausing and model publication serialize to one consistent outcome", async () => {
  const modelId = await trainingModel("pause-publication");
  const a = await trainer("pause-publication-worker");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await claimTrainingRun(a);
  const results = await Promise.allSettled([
    controlTrainingRun(modelId, run.id, 1, { action: "pause" }, account),
    completeTrainingRun(run.id, new Uint8Array([1]), a, publication),
  ]);
  expect(
    results.filter((result) => result.status === "fulfilled"),
  ).toHaveLength(1);
  const current = await readTrainingRun(run.id, await database());
  if (
    !current ||
    (current.state.status !== "paused" && current.state.status !== "succeeded")
  )
    throw new Error("Unexpected training outcome");
  expect(
    (await listTrainingAttempts(run.id, await database()))[0]?.outcome,
  ).toBe(current.state.status);
  expect(await activeTrainingRun(run.modelId, await database())).toBeNull();
});

test("owned writes refuse a missing run as not found", async () => {
  const worker = await trainer("missing-run-worker");
  await expect(
    enterTrainingPhase("missing-run", "training", worker),
  ).rejects.toThrow(TrainingRunNotFoundError);
  await expect(
    recordTrainingEpoch("missing-run", epochReport(1), worker),
  ).rejects.toThrow(TrainingRunNotFoundError);
  await expect(
    failTrainingRun("missing-run", "failed", worker),
  ).rejects.toThrow(TrainingRunNotFoundError);
});

test.each([-1, 1])(
  "session fences and progress use the supplied clock (%i day)",
  async (direction) => {
    const modelId = await trainingModel(`clock-${direction}`);
    const at = new Date(Date.now() + direction * 24 * 60 * 60_000);
    const worker = await trainer(`clock-worker-${direction}`, at);
    const run = await createTrainingRun(
      modelId,
      { recipe, targetWorkerId: worker.workerId },
      account,
    );
    expect((await claimTrainingRun(worker, at))?.id).toBe(run.id);
    try {
      const renewedAt = new Date(at.getTime() + 60_000);
      expect(await trainerHolds(run.id, worker, renewedAt)).toBe(true);
      const expiresAt = new Date(
        renewedAt.getTime() + WORKER_SESSION_LEASE_SECONDS * 1000,
      );
      const last = new Date(expiresAt.getTime() - 1);
      await enterTrainingPhase(run.id, "training", worker, last);
      const reported = await recordTrainingEpoch(
        run.id,
        epochReport(1),
        worker,
        last,
      );
      expect(reported.lastProgressAt).toBe(last.toISOString());
      await expect(
        enterTrainingPhase(run.id, "validating", worker, expiresAt),
      ).rejects.toThrow(/not owned/);
      await expect(
        recordTrainingEpoch(run.id, epochReport(2), worker, expiresAt),
      ).rejects.toThrow(/not owned/);
      expect(
        (await readTrainingHistory({ runId: run.id }))?.epochs,
      ).toHaveLength(1);
      expect(await trainerHolds(run.id, worker, expiresAt)).toBe(false);
    } finally {
      await controlTrainingRun(
        modelId,
        run.id,
        1,
        { action: "cancel" },
        account,
      );
      // A session seen a day ahead would look online to every later test.
      await (
        await database()
      )
        .delete(workerSessions)
        .where(eq(workerSessions.workerId, worker.workerId));
    }
  },
);

test("only the sender or an admin can interrupt an owned run", async () => {
  const other = await signInAs("member"),
    admin = await signInAs("admin");
  const model = await trainingModel("pause-permission");
  const run = await createTrainingRun(
    model,
    { recipe, targetWorkerId: null },
    account,
  );
  for (const action of ["pause", "cancel"] as const)
    await expect(
      controlTrainingRun(model, run.id, run.attempt, { action }, other.user.id),
    ).rejects.toMatchObject({ category: "forbidden" });
  await controlTrainingRun(
    model,
    run.id,
    run.attempt,
    { action: "pause" },
    account,
  );
  expect(
    (
      await controlTrainingRun(
        model,
        run.id,
        run.attempt,
        { action: "cancel" },
        admin.user.id,
      )
    ).state.status,
  ).toBe("cancelled");
});

test("concurrent resume and start serialize cleanly with conflict errors", async () => {
  const modelId = await trainingModel("resume-race");
  const first = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await controlTrainingRun(
    modelId,
    first.id,
    first.attempt,
    { action: "pause" },
    account,
  );
  const second = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  await controlTrainingRun(
    modelId,
    second.id,
    second.attempt,
    { action: "pause" },
    account,
  );
  const resumeBoth = await Promise.allSettled([
    controlTrainingRun(
      modelId,
      first.id,
      first.attempt,
      { action: "resume", targetWorkerId: null, restart: false },
      account,
    ),
    controlTrainingRun(
      modelId,
      second.id,
      second.attempt,
      { action: "resume", targetWorkerId: null, restart: false },
      account,
    ),
  ]);
  expect(resumeBoth.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const refused = resumeBoth.find((r) => r.status === "rejected") as
    PromiseRejectedResult | undefined;
  expect(refused?.reason).toMatchObject({ code: "training_run_conflict" });

  const winner = (
    resumeBoth.find(
      (r) => r.status === "fulfilled",
    ) as PromiseFulfilledResult<TrainingRun>
  ).value;
  await controlTrainingRun(
    modelId,
    winner.id,
    winner.attempt,
    { action: "pause" },
    account,
  );
  const raceWithStart = await Promise.allSettled([
    controlTrainingRun(
      modelId,
      winner.id,
      winner.attempt,
      { action: "resume", targetWorkerId: null, restart: false },
      account,
    ),
    createTrainingRun(modelId, { recipe, targetWorkerId: null }, account),
  ]);
  expect(raceWithStart.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const startRefused = raceWithStart.find((r) => r.status === "rejected") as
    PromiseRejectedResult | undefined;
  expect(startRefused?.reason).toMatchObject({ code: "training_run_conflict" });
  const startWinner = (
    raceWithStart.find(
      (r) => r.status === "fulfilled",
    ) as PromiseFulfilledResult<TrainingRun>
  ).value;
  await controlTrainingRun(
    modelId,
    startWinner.id,
    startWinner.attempt,
    { action: "cancel" },
    account,
  );
});

test("stale attempt cannot write or conflict against the active attempt's epochs", async () => {
  const modelId = await trainingModel("stale-epoch-fence");
  const first = await trainer("stale-epoch-worker");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: first.workerId },
    account,
  );
  const start = new Date();
  expect((await claimTrainingRun(first, start))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", first, start);
  await recordTrainingEpoch(run.id, epochReport(1), first, start);

  const later = new Date(start.getTime() + 10 * 60 * 1000);
  await trainer("stale-epoch-worker", later);
  const second = { ...first, attempt: 2 };
  expect((await claimTrainingRun(second, later))?.id).toBe(run.id);
  await enterTrainingPhase(run.id, "training", second, later);
  await recordTrainingEpoch(run.id, epochReport(1), second, later);

  // Stale attempt 1 reports a conflicting fitness for epoch 1 while attempt 2 is actively training.
  await expect(
    recordTrainingEpoch(
      run.id,
      { ...epochReport(1), fitness: 0.99 },
      first,
      later,
    ),
  ).rejects.toThrow(/not owned/);
  const history = (await readTrainingHistory({ runId: run.id }))!.epochs;
  expect(history).toHaveLength(1);
  expect(history[0]?.fitness).toBe(0.12);
  await failTrainingRun(run.id, "stopped", second);
});
