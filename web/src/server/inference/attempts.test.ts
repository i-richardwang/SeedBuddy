import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";

import type { DetectionResult } from "../../domain/detection/schema";
import type { inferenceAssignmentSchema } from "../../domain/inference/assignments";
import { InferenceAttemptConflictError } from "../../domain/inference/errors";
import { WorkerSessionConflictError } from "../../domain/workers/errors";
import { WORKER_SESSION_LEASE_SECONDS } from "../../domain/workers/presence";
import type { Worker } from "../../domain/workers/schema";
import { storeAnnotation } from "../annotations/public";
import { addModelSamples, setSampleSplit } from "../corpus/public";
import {
  archiveExperiment,
  setExperimentVersionPin,
} from "../experiments/public";
import { createImageAnalysisRefresher } from "../images/analysis-maintenance";
import { DISH_RECIPE_ID } from "../images/dish-recipe";
import { setImageDishOverride } from "../images/framing";
import * as imagesPublic from "../images/public";
import { database, transaction } from "../infra/db/client";
import {
  images,
  inferenceTasks,
  modelSamples,
  workerSessions,
} from "../infra/db/schema";
import { inferenceDemandRevision } from "../infra/demand";
import {
  createModel,
  retireModelVersion,
  setCurrentVersion,
} from "../models/registry";
import { readResult, workerPresenceDetail } from "../queries/public";
import { readReadings } from "../readings/public";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import { snapshotImages } from "../testing/corpus";
import { observeImages } from "../testing/experiments";
import {
  analyzedWithDish,
  FIXTURE_COVERAGE,
  FIXTURE_DISH,
  FIXTURE_EDGE,
  storeTexts,
} from "../testing/images";
import { registerTrainedVersion, singleClassVersion } from "../testing/models";
import {
  recordTestHeartbeat,
  TEST_HARDWARE,
  testHeartbeat,
  ULTRALYTICS_RUNTIME,
} from "../testing/workers";
import { removeWorker } from "../workers/public";
import {
  claimInferenceTask,
  completeInferenceTask,
  failInferenceTask,
} from "./attempts";
import { lockDetection } from "./lock";
import { INFERENCE_MAX_ATTEMPTS } from "./policy";
import {
  expireLapsedInferenceAttempts,
  maintainInferenceTasks,
  readInferenceTask,
  retryInferenceTask,
} from "./tasks";

const start = new Date("2030-01-01T00:00:00Z");
const later = (seconds: number) => new Date(start.getTime() + seconds * 1000);
const target = (a: InferenceAssignment) => ({
  versionId: a.manifest.modelVersionId,
  digest: a.image,
});
const owner = (a: InferenceAssignment, w: Worker) => ({
  workerId: w.workerId,
  sessionId: w.sessionId,
  attempt: a.attempt,
});
function result(a: InferenceAssignment, worker: Worker): DetectionResult {
  return {
    schemaVersion: 1,
    image: { digest: a.image, width: FIXTURE_EDGE, height: FIXTURE_EDGE },
    producer: {
      modelVersionId: a.manifest.modelVersionId,
      artifactDigest: a.manifest.artifact.digest,
      runtime: worker.runtime,
    },
    instances: [],
  };
}
const futureWorkers = new Set<string>();
afterAll(async () => {
  // Sessions seen in 2030 would look online to every later test sharing PGlite.
  if (futureWorkers.size === 0) return;
  await (
    await database()
  )
    .delete(workerSessions)
    .where(inArray(workerSessions.workerId, [...futureWorkers]));
});

async function worker(name: string, at = start) {
  futureWorkers.add(name);
  return recordTestHeartbeat(
    { ...testHeartbeat(name), runtime: ULTRALYTICS_RUNTIME },
    at,
  );
}
/** Heartbeats as a worker running this assignment does. */
async function beat(w: Worker, a: InferenceAssignment, at: Date) {
  return recordTestHeartbeat(
    {
      ...w,
      hardware: TEST_HARDWARE,
      activeWork: { kind: "inference", ...target(a), attempt: a.attempt },
    },
    at,
  );
}
async function claimImage(
  w: Worker,
  digest: string,
  at = start,
): Promise<InferenceAssignment> {
  await recordTestHeartbeat({ ...w, hardware: TEST_HARDWARE }, at);
  for (let n = 0; n < 1000; n++) {
    const a = await claimInferenceTask(w, at);
    if (!a) throw new Error(`No work for ${digest}`);
    if (a.image === digest) return a;
    await completeInferenceTask(target(a), result(a, w), owner(a, w), at);
  }
  throw new Error("Could not reach test image");
}
async function setup(name: string) {
  const { digests } = await observeImages(name, [name]);
  const w = await worker(name);
  const a = await claimImage(w, digests[0]!);
  return { w, a, t: target(a), o: owner(a, w) };
}

test("a slot returns its existing attempt on a repeated claim; another worker can take the next image", async () => {
  const { w, a } = await setup("single-slot");
  await observeImages("single-slot-next", ["single-slot-next"]);
  const same = await claimInferenceTask(w, later(1));
  expect(same?.attempt).toBe(a.attempt);
  expect(same?.image).toBe(a.image);
  expect(same?.deadlineAt).toBe(a.deadlineAt);
  const other = await claimInferenceTask(
    await worker("single-slot-other"),
    later(1),
  );
  expect(other).not.toBeNull();
  expect(target(other!)).not.toEqual(target(a));
});

test("offline ownership expires and is reclaimed without a maintenance process", async () => {
  const { w, a, t, o } = await setup("offline");
  const lapsed = WORKER_SESSION_LEASE_SECONDS;
  const second = await worker("offline-other", later(lapsed));
  await maintainInferenceTasks(later(lapsed - 1));
  expect((await readInferenceTask(t))?.status).toBe("running");
  await claimInferenceTask(second, later(lapsed));
  const resumed = await claimImage(second, a.image, later(lapsed + 6));
  expect(resumed.attempt).toBe(a.attempt + 1);
  // The first worker comes back: its session lives on, but the work does not return to it.
  expect((await beat(w, a, later(lapsed + 7))).activeWorkHeld).toBe(false);
  await expect(
    completeInferenceTask(t, result(a, w), o, later(lapsed + 7)),
  ).rejects.toBeInstanceOf(InferenceAttemptConflictError);
  const state = await readInferenceTask(t);
  expect(state?.attempts[0]?.failure?.code).toBe("lease_expired");
});

test("heartbeats cannot extend a stuck execution beyond its fixed deadline", async () => {
  const { w, a, t, o } = await setup("stuck");
  const deadline = new Date(a.deadlineAt);
  for (let ms = start.getTime(); ms <= deadline.getTime(); ms += 30_000)
    expect((await beat(w, a, new Date(ms))).activeWorkHeld).toBe(true);
  await expect(
    completeInferenceTask(t, result(a, w), o, deadline),
  ).rejects.toBeInstanceOf(InferenceAttemptConflictError);
  await maintainInferenceTasks(deadline);
  expect((await readInferenceTask(t))?.attempts[0]?.failure?.code).toBe(
    "timeout",
  );
  expect((await beat(w, a, deadline)).activeWorkHeld).toBe(false);
  const second = await worker("stuck-other");
  const resumed = await claimImage(
    second,
    a.image,
    new Date(deadline.getTime() + 6000),
  );
  expect(resumed.attempt).toBe(a.attempt + 1);
  await expect(
    completeInferenceTask(
      t,
      result(a, w),
      o,
      new Date(deadline.getTime() + 7000),
    ),
  ).rejects.toBeInstanceOf(InferenceAttemptConflictError);
});

test("a new attempt fences the old attempt even within the same worker session", async () => {
  const { w, a, t, o } = await setup("same-session");
  await failInferenceTask(
    t,
    { code: "execution", message: "GPU failed" },
    o,
    later(1),
  );
  const next = await claimImage(w, a.image, later(62));
  expect(next.attempt).toBe(a.attempt + 1);
  expect((await beat(w, a, later(63))).activeWorkHeld).toBe(false);
  expect((await beat(w, next, later(63))).activeWorkHeld).toBe(true);
  await expect(
    completeInferenceTask(t, result(a, w), o, later(63)),
  ).rejects.toBeInstanceOf(InferenceAttemptConflictError);
  await completeInferenceTask(t, result(next, w), owner(next, w), later(63));
});

test("success receipt replay survives a lost response and lease expiry; a different payload is refused", async () => {
  const { w, a, t, o } = await setup("receipt");
  const body = result(a, w);
  await completeInferenceTask(t, body, o, later(1));
  await completeInferenceTask(t, body, o, later(10000));
  await expect(
    completeInferenceTask(
      t,
      {
        ...body,
        instances: [
          {
            id: "new",
            class: "ungerminated",
            score: 0.5,
            bbox: { x: 0, y: 0, width: 1, height: 1 },
          },
        ],
      },
      o,
      later(10000),
    ),
  ).rejects.toBeInstanceOf(InferenceAttemptConflictError);
  expect((await readInferenceTask(t))?.status).toBe("succeeded");
  expect((await readInferenceTask(t))?.attempts).toHaveLength(1);
});

test("transient failure retries finitely, cools the worker, and manual retry preserves history", async () => {
  const { w, a, t } = await setup("retry-budget");
  let current = a;
  for (let i = 0; i < 3; i++) {
    const failure = {
      code: "transport" as const,
      message: "image transfer failed",
    };
    await failInferenceTask(t, failure, owner(current, w), later(i * 70 + 1));
    await failInferenceTask(t, failure, owner(current, w), later(i * 70 + 2));
    expect(await claimInferenceTask(w, later(i * 70 + 3))).toBeNull();
    if (i < 2) current = await claimImage(w, a.image, later((i + 1) * 70));
  }
  const failed = await readInferenceTask(t);
  expect(failed?.status).toBe("failed");
  expect(failed?.attempts).toHaveLength(3);
  await maintainInferenceTasks(later(300));
  expect((await readInferenceTask(t))?.status).toBe("failed");
  await retryInferenceTask(t);
  const retried = await claimImage(
    await worker("retry-budget-fresh"),
    a.image,
    later(301),
  );
  expect(retried.attempt).toBe(4);
  expect((await readInferenceTask(t))?.attemptsInCycle).toBe(1);
  expect((await readInferenceTask(t))?.attempts).toHaveLength(4);
});

test("worker cooldown survives a session restart while another worker takes over", async () => {
  const { w, a, t, o } = await setup("restart-cooldown");
  await failInferenceTask(
    t,
    { code: "transport", message: "Disconnected" },
    o,
    later(1),
  );
  const restarted = await recordTestHeartbeat(
    {
      ...w,
      hardware: TEST_HARDWARE,
      sessionId: crypto.randomUUID(),
      startedAt: later(2).toISOString(),
    },
    later(2),
  );
  expect(await claimInferenceTask(restarted, later(7))).toBeNull();
  const replacement = await claimImage(
    await worker("restart-cooldown-other"),
    a.image,
    later(7),
  );
  expect(replacement.attempt).toBe(a.attempt + 1);
  const { digests } = await observeImages("cooldown-ended", ["cooldown-ended"]);
  expect((await claimImage(restarted, digests[0]!, later(62))).image).toBe(
    digests[0]!,
  );
});

test("permanent failure terminates immediately and is visible as a task failure", async () => {
  const { t, o } = await setup("bad-input");
  await failInferenceTask(
    t,
    { code: "invalid_input", message: "Source image is invalid" },
    o,
    later(1),
  );
  expect((await readInferenceTask(t))?.status).toBe("failed");
});

test("worker removal preserves task and attempt history and permits reassignment", async () => {
  const { w, a, t } = await setup("removed-inference");
  await removeWorker(w.workerId);
  await maintainInferenceTasks(later(1));
  const resumed = await claimImage(
    await worker("removed-inference-other"),
    a.image,
    later(7),
  );
  expect(resumed.attempt).toBe(a.attempt + 1);
  expect((await readInferenceTask(t))?.attempts[0]?.workerId).toBe(w.workerId);
});

test("concurrent completion and expiry leave one coherent terminal attempt", async () => {
  const { w, a, t, o } = await setup("completion-race");
  await Promise.allSettled([
    completeInferenceTask(t, result(a, w), o, later(1)),
    maintainInferenceTasks(later(WORKER_SESSION_LEASE_SECONDS + 1)),
  ]);
  const state = await readInferenceTask(t);
  expect(["succeeded", "queued"]).toContain(state!.status);
  expect(state?.attempts[0]?.status).not.toBe("running");
});

test("candidate evaluation materializes only validation images", async () => {
  const baseline = await singleClassVersion(
    "evaluation-tasks",
    "evaluation-baseline",
  );
  const candidate = await registerTrainedVersion(
    "evaluation-tasks",
    "evaluation-candidate",
  );
  const [val, train] = await snapshotImages(candidate, [
    { content: "evaluation-val", split: "val", reviewed: { ungerminated: 1 } },
    {
      content: "evaluation-train",
      split: "train",
      reviewed: { ungerminated: 1 },
    },
  ]);
  await maintainInferenceTasks(start);
  for (const versionId of [baseline.id, candidate.id]) {
    expect(await readInferenceTask({ versionId, digest: val! })).not.toBeNull();
    expect(await readInferenceTask({ versionId, digest: train! })).toBeNull();
  }
});

test("expired attempts do not appear as active recognition on the status page", async () => {
  const { t, o } = await setup("status-expired");
  await failInferenceTask(
    t,
    { code: "execution", message: "stopped" },
    o,
    later(1),
  );
  expect(
    (await workerPresenceDetail({ id: "reader", role: "member" })).workers.find(
      (w) => w.workerId === o.workerId,
    )?.activity,
  ).toBeNull();
  expect(
    await (
      await database()
    )
      .select()
      .from(inferenceTasks)
      .where(
        and(
          eq(inferenceTasks.imageId, t.digest),
          eq(inferenceTasks.modelVersionId, t.versionId),
        ),
      ),
  ).toHaveLength(1);
});

test("concurrent claims serialize one slot and distribute different slots without duplicates", async () => {
  await observeImages("parallel-slots", [
    "parallel-a",
    "parallel-b",
    "parallel-c",
  ]);
  const one = await worker("parallel-one", later(4000));
  const two = await worker("parallel-two", later(4000));
  const [first, repeated] = await Promise.all([
    claimInferenceTask(one, later(4000)),
    claimInferenceTask(one, later(4000)),
  ]);
  expect(first).not.toBeNull();
  expect(repeated).toEqual(first);
  const [held, other] = await Promise.all([
    claimInferenceTask(one, later(4001)),
    claimInferenceTask(two, later(4001)),
  ]);
  expect(held).not.toBeNull();
  expect(other).not.toBeNull();
  expect(target(held!)).not.toEqual(target(other!));
});

test("a heartbeat racing reclamation leaves the worker and the task in agreement", async () => {
  const { w, a, t } = await setup("beat-race");
  const [receipt] = await Promise.all([
    beat(w, a, later(WORKER_SESSION_LEASE_SECONDS - 1)),
    maintainInferenceTasks(later(WORKER_SESSION_LEASE_SECONDS + 1)),
  ]);
  const last = await beat(w, a, later(WORKER_SESSION_LEASE_SECONDS + 2));
  expect((await readInferenceTask(t))?.status).toBe(
    last.activeWorkHeld ? "running" : "queued",
  );
  if (last.activeWorkHeld) expect(receipt.activeWorkHeld).toBe(true);
});

test("a restarted worker loses its attempt at once and can take new work", async () => {
  const { w, a, t, o } = await setup("replaced-session");
  const restarted = await recordTestHeartbeat(
    {
      ...w,
      hardware: TEST_HARDWARE,
      sessionId: "session-restarted",
      startedAt: later(1).toISOString(),
      activeWork: { kind: "inference", ...t, attempt: a.attempt },
    },
    later(1),
  );
  expect(restarted.activeWorkHeld).toBe(false);
  await expect(
    completeInferenceTask(t, result(a, w), o, later(1)),
  ).rejects.toBeInstanceOf(WorkerSessionConflictError);
  await maintainInferenceTasks(later(1));
  expect((await readInferenceTask(t))?.attempts[0]?.failure?.code).toBe(
    "session_replaced",
  );
});

test("a slot whose task was deleted takes the next one", async () => {
  const { w, a, t } = await setup("deleted-task");
  const db = await database();
  await db
    .delete(inferenceTasks)
    .where(
      and(
        eq(inferenceTasks.imageId, t.digest),
        eq(inferenceTasks.modelVersionId, t.versionId),
      ),
    );
  const next = await claimInferenceTask(w, later(1));
  expect(next).not.toBeNull();
  expect((await beat(w, next!, later(1))).activeWorkHeld).toBe(true);
  if (next!.attempt !== a.attempt || next!.image !== a.image)
    expect((await beat(w, a, later(1))).activeWorkHeld).toBe(false);
});

type InferenceAssignment = z.infer<typeof inferenceAssignmentSchema>;

test("each claim uses the model version’s inference area", async () => {
  const baseline = await singleClassVersion("dish-claim-detector", "dish-v0");
  const { digests } = await observeImages(
    "dish-claim",
    ["dish-claim"],
    baseline,
  );
  const digest = digests[0]!;
  await analyzedWithDish(digest);
  const w = await worker("dish-claim");
  const claimVersion = async (versionId: string) => {
    for (let n = 0; n < 1000; n++) {
      const a = await claimInferenceTask(w, start);
      if (!a) throw new Error(`No work for ${versionId}`);
      if (a.image === digest && a.manifest.modelVersionId === versionId)
        return a;
      await completeInferenceTask(target(a), result(a, w), owner(a, w), start);
    }
    throw new Error("Could not reach the version's task");
  };
  const initial = await claimVersion(baseline.id);
  expect(initial.coverage).toBeNull();
  await completeInferenceTask(
    target(initial),
    result(initial, w),
    owner(initial, w),
    start,
  );

  const framed = await registerTrainedVersion(
    baseline.modelId,
    "dish-v1",
    "dish",
  );
  await setCurrentVersion({ model: baseline.modelId, version: framed.id });
  const dish = await claimVersion(framed.id);
  expect(dish.manifest.artifact.inference.area).toBe("dish");
  expect(dish.coverage).toEqual(FIXTURE_COVERAGE);
  await completeInferenceTask(
    target(dish),
    result(dish, w),
    owner(dish, w),
    start,
  );

  const whole = await registerTrainedVersion(baseline.modelId, "whole-v1");
  await setCurrentVersion({ model: baseline.modelId, version: whole.id });
  expect((await claimVersion(whole.id)).coverage).toBeNull();
});

test("corpus uploads queue current-version inference only for unconfirmed samples", async () => {
  const { id: model } = await createModel({
    id: "predetect-corpus",
    name: "Predetect corpus",
    classes: ["seed"],
  });
  const [unread, confirmed] = await storeTexts([
    "predetect-unread",
    "predetect-confirmed",
  ]);
  await addModelSamples({
    model,
    images: [unread!, confirmed!].map((digest) => ({
      digest,
      filename: `${digest}.jpg`,
    })),
  });
  await setSampleSplit({ model, digest: confirmed!, split: "train" });
  await storeAnnotation(
    { modelId: model, digest: confirmed! },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  const version = await registerTrainedVersion(model);
  await maintainInferenceTasks();
  const task = (digest: string) =>
    readInferenceTask({ versionId: version.id, digest });
  expect(await task(unread!)).toBeNull();
  await setCurrentVersion({ model, version: version.id });
  await maintainInferenceTasks();
  expect(await task(unread!)).toMatchObject({ status: "queued" });
  expect(await task(confirmed!)).toBeNull();
});

test("dish-area inference waits for framing readiness and archived experiments generate no new demand", async () => {
  const { id: model } = await createModel({
    id: "dish-demand-gate",
    name: "Dish demand gate",
    classes: ["seed"],
    area: "dish",
  });
  const version = await registerTrainedVersion(model, "dish-v1", "dish");
  await setCurrentVersion({ model, version: version.id });
  const active = await observeImages(
    "dish-gate-active",
    ["dish-gate-a"],
    version,
  );
  const frozen = await observeImages(
    "dish-gate-archived",
    ["dish-gate-b"],
    version,
  );
  await archiveExperiment({ experiment: frozen.experiment.id });
  await analyzedWithDish(frozen.digests[0]!);

  await maintainInferenceTasks();
  expect(
    await readInferenceTask({
      versionId: version.id,
      digest: active.digests[0]!,
    }),
  ).toBeNull();
  expect(
    await readInferenceTask({
      versionId: version.id,
      digest: frozen.digests[0]!,
    }),
  ).toBeNull();

  await analyzedWithDish(active.digests[0]!);
  await maintainInferenceTasks();
  expect(
    await readInferenceTask({
      versionId: version.id,
      digest: active.digests[0]!,
    }),
  ).toMatchObject({ status: "queued" });
  expect(
    await readInferenceTask({
      versionId: version.id,
      digest: frozen.digests[0]!,
    }),
  ).toBeNull();

  const wholeImage = await singleClassVersion("whole-image-demand", "whole-v0");
  const wholeImageExperiment = await observeImages(
    "whole-image-no-wait",
    ["unframed-photo"],
    wholeImage,
  );
  await maintainInferenceTasks();
  expect(
    await readInferenceTask({
      versionId: wholeImage.id,
      digest: wholeImageExperiment.digests[0]!,
    }),
  ).toMatchObject({ status: "queued" });
});

const detected = async (digest: string, model: string, version: string) =>
  (await readReadings({ digest, modelId: model }, await database(), version))
    ?.detection ?? null;

test("a new framing expires dish detections and leaves whole-image and archived readings alone", async () => {
  const { id: model } = await createModel({
    id: "dish-expiry",
    name: "Dish expiry",
    classes: ["seed"],
    area: "dish",
  });
  const active = await registerTrainedVersion(model, "active-dish", "dish");
  const archived = await registerTrainedVersion(model, "archived-dish", "dish");
  const whole = await registerTrainedVersion(model, "whole-image", "image");
  const following = await observeImages(
    "dish-expiry-active",
    ["dish-expiry-photo"],
    active,
  );
  const digest = following.digests[0]!;
  await analyzedWithDish(digest);
  const frozen = await observeImages(
    "dish-expiry-archived",
    ["dish-expiry-photo"],
    archived,
  );
  const w = await worker("dish-expiry-worker");
  for (const version of [active, archived, whole]) {
    await setCurrentVersion({ model, version: version.id });
    await setExperimentVersionPin({
      experiment: following.experiment.id,
      versionId: version.id,
    });
    const a = await claimImage(w, digest);
    expect(a.manifest.modelVersionId).toBe(version.id);
    await completeInferenceTask(target(a), result(a, w), owner(a, w), start);
  }
  await archiveExperiment({ experiment: frozen.experiment.id });
  await setExperimentVersionPin({
    experiment: following.experiment.id,
    versionId: active.id,
  });

  await setImageDishOverride({ digest, override: { kind: "full" } });

  expect(await detected(digest, model, active.id)).toBeNull();
  expect(await detected(digest, model, whole.id)).not.toBeNull();
  const kept = (await readResult(frozen.experiment.id, "live"))!;
  expect(
    kept.result.rows.flatMap(({ cells }) =>
      cells.flatMap(({ image }) => image ?? []),
    ),
  ).toMatchObject([{ digest, state: "analyzed" }]);
  await maintainInferenceTasks();
  const queued = await readInferenceTask({ versionId: active.id, digest });
  expect(queued).toMatchObject({
    status: "queued",
    attempt: 1,
    attemptsInCycle: 0,
  });
  for (const version of [archived, whole])
    expect(
      await readInferenceTask({ versionId: version.id, digest }),
    ).toMatchObject({ status: "succeeded" });
});

async function claimDishPhoto(name: string) {
  const { id: model } = await createModel({
    id: name,
    name,
    classes: ["seed"],
    area: "dish",
  });
  const version = await registerTrainedVersion(model, "dish", "dish");
  await setCurrentVersion({ model, version: version.id });
  const {
    digests: [digest],
  } = await observeImages(name, [name], version);
  if (!digest) throw new Error("Expected a photograph");
  await analyzedWithDish(digest);
  const w = await worker(name);
  const claim = await claimImage(w, digest);
  const selectFullImage = () =>
    setImageDishOverride({ digest, override: { kind: "full" } });
  const detection = () => detected(digest, model, version.id);
  return { w, digest, version, claim, selectFullImage, detection };
}

test("a result read under an older framing is dropped and the image is read again", async () => {
  const {
    w,
    digest,
    claim: previous,
    selectFullImage,
    detection,
  } = await claimDishPhoto("reframed-claim");
  expect(previous.coverage).toEqual(FIXTURE_COVERAGE);
  await selectFullImage();
  const held = await claimInferenceTask(w, later(1));
  expect(held).toMatchObject({
    attempt: previous.attempt,
    coverage: previous.coverage,
  });
  await completeInferenceTask(
    target(previous),
    result(previous, w),
    owner(previous, w),
    later(2),
  );
  expect(await detection()).toBeNull();
  expect(await readInferenceTask(target(previous))).toMatchObject({
    status: "queued",
    attemptsInCycle: 0,
    attempts: [{ status: "succeeded" }],
  });
  const next = await claimImage(w, digest, later(3));
  expect(next.attempt).toBeGreaterThan(previous.attempt);
  expect(next.coverage).toBeNull();
  const reread = result(next, w);
  await completeInferenceTask(target(next), reread, owner(next, w), later(4));
  expect(await detection()).toEqual(reread);
});

test("a failure counts against the framing it read, and restoring a framing restores its detection", async () => {
  const { w, digest, claim, selectFullImage, detection } =
    await claimDishPhoto("failed-framing");
  const first = result(claim, w);
  await completeInferenceTask(target(claim), first, owner(claim, w), start);
  await selectFullImage();
  const second = await claimImage(w, digest, later(1));
  await failInferenceTask(
    target(second),
    { code: "invalid_input", message: "corrupt" },
    owner(second, w),
    later(2),
  );
  await maintainInferenceTasks(later(3));
  expect(await readInferenceTask(target(second))).toMatchObject({
    status: "failed",
  });

  await analyzedWithDish(digest);
  await (
    await database()
  )
    .update(images)
    .set({ dishOverride: null })
    .where(eq(images.id, digest));
  expect(await detection()).toEqual(first);
  await maintainInferenceTasks(later(4));
  expect(await readInferenceTask(target(second))).toMatchObject({
    status: "succeeded",
  });

  await setImageDishOverride({
    digest,
    override: { kind: "dish", circle: { x: 30, y: 30, radius: 20 } },
  });
  await maintainInferenceTasks(later(5));
  expect(await readInferenceTask(target(second))).toMatchObject({
    status: "queued",
    attemptsInCycle: 0,
  });
});

test("a failure under an older framing starts over", async () => {
  const { w, claim, selectFullImage } = await claimDishPhoto("failed-reframed");
  await failInferenceTask(
    target(claim),
    { code: "invalid_input", message: "corrupt" },
    owner(claim, w),
    start,
  );
  await maintainInferenceTasks(later(1));
  expect(await readInferenceTask(target(claim))).toMatchObject({
    status: "failed",
  });
  await selectFullImage();
  await maintainInferenceTasks(later(2));
  expect(await readInferenceTask(target(claim))).toMatchObject({
    status: "queued",
    attempt: claim.attempt,
    attemptsInCycle: 0,
    error: null,
  });
});

describe("an attempt that fails after the framing changed counts for nothing", () => {
  type Claimed = Awaited<ReturnType<typeof claimDishPhoto>>;
  const report =
    (code: "invalid_input" | "execution") =>
    ({ w, claim }: Claimed) =>
      failInferenceTask(
        target(claim),
        { code, message: "corrupt" },
        owner(claim, w),
        later(1),
      );
  const slug = (ending: string) => `reframed-${ending.replaceAll(" ", "-")}`;
  const lapsed = later(WORKER_SESSION_LEASE_SECONDS + 1);
  const endings: [string, (claimed: Claimed) => Promise<unknown>, Date][] = [
    ["a permanent failure", report("invalid_input"), later(1)],
    ["a failure of its last try", report("execution"), later(1)],
    ["a lost worker", () => expireLapsedInferenceAttempts(lapsed), lapsed],
  ];
  for (const [ending, end, at] of endings) {
    test(`${ending} leaves the image queued for its new framing at once`, async () => {
      const claimed = await claimDishPhoto(slug(ending));
      const { claim, digest, selectFullImage } = claimed;
      const db = await database();
      await db
        .update(inferenceTasks)
        .set({
          attempt: INFERENCE_MAX_ATTEMPTS,
          attemptsInCycle: INFERENCE_MAX_ATTEMPTS,
        })
        .where(eq(inferenceTasks.imageId, digest));
      await selectFullImage();
      const demand = inferenceDemandRevision();
      await end(claimed);

      expect(await readInferenceTask(target(claim))).toMatchObject({
        status: "queued",
        attemptsInCycle: 0,
        availableAt: at.toISOString(),
        error: null,
        attempts: [{ status: "failed" }],
      });
      expect(inferenceDemandRevision()).toBeGreaterThan(demand);
      // No scan and no backoff in between: the next free worker reads the new framing.
      const other = await worker(`${slug(ending)}-other`, at);
      const next = await claimImage(other, digest, at);
      expect(next.attempt).toBeGreaterThan(claim.attempt);
      expect(next.coverage).toBeNull();
    });
  }

  test("while one under the current framing still ends the task", async () => {
    const claimed = await claimDishPhoto("same-framing");
    await report("invalid_input")(claimed);
    expect(await readInferenceTask(target(claimed.claim))).toMatchObject({
      status: "failed",
      error: "corrupt",
    });
  });
});

test("a new analysis recipe expires the detections of the old one", async () => {
  const { w, digest, claim, detection } =
    await claimDishPhoto("recipe-upgrade");
  await completeInferenceTask(
    target(claim),
    result(claim, w),
    owner(claim, w),
    start,
  );
  expect(await detection()).not.toBeNull();
  const db = await database();
  const circle = { x: 30, y: 30, radius: 22 };
  await db
    .update(images)
    .set({
      dishAnalysis: { recipe: "b".repeat(64), circle: FIXTURE_DISH },
      dishAnalysisAttemptedAt: null,
    })
    .where(eq(images.id, digest));
  expect(await detection()).toBeNull();
  await maintainInferenceTasks(later(1));
  expect(await readInferenceTask(target(claim))).toMatchObject({
    status: "succeeded",
  });

  const refresh = createImageAnalysisRefresher(async (image) =>
    image.digest === digest ? { recipe: DISH_RECIPE_ID, circle } : null,
  );
  await refresh({ limit: 1000 });
  await maintainInferenceTasks(later(2));
  expect(await detection()).toBeNull();
  const next = await claimImage(w, digest, later(3));
  expect(next.coverage?.circle).toEqual(circle);
  await completeInferenceTask(
    target(next),
    result(next, w),
    owner(next, w),
    later(4),
  );
  expect(await detection()).not.toBeNull();
});

contendedTest(
  "a framing changed while a worker publishes leaves the result stale",
  async () => {
    const { w, digest, version, claim, selectFullImage, detection } =
      await claimDishPhoto("publishing-framing");
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const lock = transaction(async (db) => {
      await lockDetection(digest, version.id, db);
      held.resolve();
      await release.promise;
    });
    const work: Promise<void>[] = [lock];
    try {
      await Promise.race([held.promise, lock]);
      work.push(
        completeInferenceTask(
          target(claim),
          result(claim, w),
          owner(claim, w),
          start,
        ),
      );
      await waitForLockContention(testDatabaseUrl!);
      await selectFullImage();
    } finally {
      release.resolve();
      await Promise.all(work);
    }
    expect(await detection()).toBeNull();
    await maintainInferenceTasks(later(1));
    expect(await readInferenceTask(target(claim))).toMatchObject({
      status: "queued",
    });
  },
);

test("retrying a failed task on a retired version fails explicitly instead of silently succeeding", async () => {
  const { id: model } = await createModel({
    id: "retired-retry-check",
    name: "Retired retry check",
    classes: ["seed"],
  });
  const version = await registerTrainedVersion(model, "retired-v1", "image");
  await setCurrentVersion({ model, version: version.id });
  const { digests } = await observeImages(
    "retired-retry-exp",
    ["retired-retry-photo"],
    version,
  );
  const w = await worker("retired-retry-worker");
  const a = await claimImage(w, digests[0]!);
  const t = target(a);
  await failInferenceTask(
    t,
    { code: "invalid_input", message: "corrupt" },
    owner(a, w),
    later(1),
  );
  const replacement = await registerTrainedVersion(
    model,
    "retired-v2",
    "image",
  );
  await setCurrentVersion({ model, version: replacement.id });
  await retireModelVersion({ model, version: version.id });
  await expect(retryInferenceTask(t)).rejects.toBeInstanceOf(
    InferenceAttemptConflictError,
  );
  expect((await readInferenceTask(t))?.status).toBe("failed");
});

test("a queued retry claimed after the framing changed starts a new attempt budget", async () => {
  const { w, digest, claim, selectFullImage } =
    await claimDishPhoto("reframed-retry");
  await failInferenceTask(
    target(claim),
    { code: "execution", message: "GPU failed" },
    owner(claim, w),
    later(1),
  );
  expect(await readInferenceTask(target(claim))).toMatchObject({
    status: "queued",
    attemptsInCycle: 1,
  });
  await selectFullImage();
  const next = await claimImage(
    await worker("reframed-retry-other"),
    digest,
    later(62),
  );
  expect(next.coverage).toBeNull();
  expect(await readInferenceTask(target(claim))).toMatchObject({
    attempt: claim.attempt + 1,
    attemptsInCycle: 1,
  });
});

test("an idle worker finds committed demand at once but does not scan for it on every claim", async () => {
  const w = await worker("idle-claims", later(90_000));
  const at = (seconds: number) => later(100_000 + seconds);
  const drain = async (when: Date) => {
    await recordTestHeartbeat({ ...w, hardware: TEST_HARDWARE }, when);
    let a = await claimInferenceTask(w, when);
    while (a) {
      await completeInferenceTask(target(a), result(a, w), owner(a, w), when);
      a = await claimInferenceTask(w, when);
    }
  };
  // The first pass requeues what earlier tests left running, for a retry within a minute.
  await drain(at(-100));
  await drain(at(0));

  const version = await singleClassVersion("idle-claims", "idle-v1");
  const [unnoticed, noticed] = await storeTexts(["idle-1", "idle-2"]);
  await drain(at(0));
  // Written behind the services' back, as another process would.
  await (await database()).insert(modelSamples).values({
    modelId: version.modelId,
    imageId: unnoticed!,
    filename: "idle-1.jpg",
    addedAt: start,
    split: "train",
  });
  for (const seconds of [0, 5, 10, 29])
    expect(await claimInferenceTask(w, at(seconds))).toBeNull();
  const late = await claimInferenceTask(w, at(30));
  expect(late?.image).toBe(unnoticed!);
  await completeInferenceTask(
    target(late!),
    result(late!, w),
    owner(late!, w),
    at(30),
  );
  expect(await claimInferenceTask(w, at(31))).toBeNull();

  await addModelSamples({
    model: version.modelId,
    images: [{ digest: noticed!, filename: "idle-2.jpg" }],
  });
  const next = await claimInferenceTask(w, at(32));
  expect(next?.image).toBe(noticed!);
  await completeInferenceTask(
    target(next!),
    result(next!, w),
    owner(next!, w),
    at(32),
  );
});

test("interrupted, session_replaced, and stale-framing failures do not cool the worker", async () => {
  for (const code of ["interrupted", "session_replaced"] as const) {
    const { w, a, t, o } = await setup(`no-cool-${code}`);
    await failInferenceTask(t, { code, message: "clean stop" }, o, later(1));
    const next = await claimImage(w, a.image, later(7));
    expect(next.attempt).toBe(a.attempt + 1);
  }

  const { w, digest, claim, selectFullImage } = await claimDishPhoto(
    "no-cool-stale-framing",
  );
  await selectFullImage();
  await failInferenceTask(
    target(claim),
    { code: "execution", message: "old framing failed" },
    owner(claim, w),
    later(1),
  );
  const next = await claimImage(w, digest, later(2));
  expect(next.attempt).toBe(claim.attempt + 1);
  expect(next.coverage).toBeNull();
});

test("claimFraming skips dispatch instead of falling back to full when dish coverage is pending or obsolete", async () => {
  for (const fallback of ["pending", "obsolete"] as const) {
    const { id: model } = await createModel({
      id: `skip-${fallback}`,
      name: `Skip ${fallback}`,
      classes: ["seed"],
      area: "dish",
    });
    const version = await registerTrainedVersion(model, "dish-v1", "dish");
    await setCurrentVersion({ model, version: version.id });
    const {
      digests: [digest],
    } = await observeImages(`skip-${fallback}`, [`skip-${fallback}`], version);
    await analyzedWithDish(digest!);
    await maintainInferenceTasks(start);
    const w = await worker(`skip-${fallback}-worker`);
    const spy = spyOn(imagesPublic, "resolveDishCoverage").mockReturnValue({
      coverage: null,
      fallback,
    });
    try {
      expect(await claimInferenceTask(w, start)).toBeNull();
      expect(
        await readInferenceTask({ versionId: version.id, digest: digest! }),
      ).toMatchObject({ status: "queued", attempt: 0 });
    } finally {
      spy.mockRestore();
    }
  }
});
