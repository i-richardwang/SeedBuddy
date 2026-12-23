import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import type { ModelTab } from "../../domain/models/read-model";
import { STANDARD_RECIPE } from "../../domain/training/recipes";
import {
  cancelAnnotationRun,
  createAnnotationRun,
} from "../annotation-runs/public";
import { storeAnnotation } from "../annotations/documents";
import { decideImageSuggestions } from "../annotations/image-decisions";
import {
  appendChanges,
  createChangeset,
  submitChangeset,
} from "../annotations/public";
import { archiveExperiment } from "../experiments/lifecycle";
import { markImageUnclear } from "../images/unclear";
import { database } from "../infra/db/client";
import { changesetImages } from "../infra/db/schema";
import { addInboxPhoto, inboxProgress } from "../photos/inbox";
import { agentProposal } from "../testing/annotation";
import { signInAs } from "../testing/auth";
import { observeSamples, snapshotImages } from "../testing/corpus";
import { observeImages } from "../testing/experiments";
import {
  analyzedWithDish,
  countedImageResult,
  countedResult,
  storeTexts,
} from "../testing/images";
import {
  seedDetectionResult,
  seedInferenceTaskFailure,
} from "../testing/inference";
import { registerTrainedVersion, singleClassVersion } from "../testing/models";
import {
  epochReport,
  owner,
  trainer,
  trainingModel,
} from "../testing/training";
import {
  recordTestHeartbeat,
  testHeartbeat,
  ULTRALYTICS_RUNTIME,
  ultralyticsWorker,
} from "../testing/workers";
import { controlTrainingRun } from "../training/control";
import {
  claimTrainingRun,
  createTrainingRun,
  enterTrainingPhase,
  failTrainingRun,
  recordTrainingEpoch,
} from "../training/runs";
import { annotationImage } from "./annotation-image";
import { experimentObservationImageDetail } from "./experiment-observation-image-detail";
import { modelDetail } from "./model-detail";
import {
  annotationImageStamp,
  observationImageStamp,
  readModelStamp,
  readTrainingRunStamp,
} from "./stamps";
import { trainingRecordDetail } from "./training-record-detail";
import {
  workerPresenceDetail,
  workerPresenceStamp,
} from "./worker-presence-detail";

const account = (await signInAs("member")).user.id;

type Stamp = string | null | undefined;

/**
 * Follows one page through its changes. A probe that disagreed with the loader would reload the
 * page forever, so both are read twice; `moves` says whether the page had something to pick up.
 */
function page(load: () => Promise<Stamp>, probe: () => Promise<Stamp>) {
  let last: Stamp;
  return async (what: string, moves = true) => {
    const loaded = await load();
    expect(typeof loaded, what).toBe("string");
    expect(await probe(), what).toBe(loaded);
    expect(await load(), what).toBe(loaded);
    expect(loaded !== last, what).toBe(moves);
    last = loaded;
  };
}

test("an image's stamp follows its reading, annotation, proposals and dish on both image pages", async () => {
  const { version, digests, images, experiment } = await observeImages(
    "stamp-images",
    ["stamp-image", "stamp-failed", "stamp-other"],
    await singleClassVersion("stamp-images", "stamp-v1"),
  );
  const [digest, failed, other] = digests as [string, string, string];
  const { modelId } = version;
  const pages = (index: number, imageId: string) => {
    const ref = { modelId, digest: imageId };
    const annotated = page(
      async () => (await annotationImage(ref))?.stamp,
      () => annotationImageStamp(ref),
    );
    const observed = page(
      async () =>
        (await experimentObservationImageDetail(images[index]!))?.stamp,
      () => observationImageStamp(images[index]!),
    );
    return async (what: string, moves = true) => {
      await annotated(what, moves);
      await observed(what, moves);
    };
  };
  const first = pages(0, digest);
  const second = pages(1, failed);
  await first("as uploaded");
  await second("as uploaded");

  await seedDetectionResult(
    { versionId: version.id, digest },
    countedImageResult(version, digest, 2),
    ultralyticsWorker,
  );
  await first("a detection arrives");
  await second("another image's detection", false);

  await seedInferenceTaskFailure(
    { versionId: version.id, digest: failed },
    "unreadable",
  );
  await second("the task fails");

  await analyzedWithDish(digest);
  await first("the dish is analyzed");

  await agentProposal({ modelId, digest });
  await first("the agent proposes a scan");

  await storeAnnotation({ modelId, digest: failed }, [], null, "reviewer");
  await second("a draft is saved");

  await markImageUnclear({ digest: failed });
  await second("the image is marked unclear");

  await storeAnnotation({ modelId, digest: other }, [], null, "reviewer", {
    kind: "save",
    complete: true,
  });
  await first("another image is annotated", false);

  await archiveExperiment({ experiment: experiment.id });
  expect((await experimentObservationImageDetail(images[0]!))?.stamp).toBe(
    null,
  );
  expect(await observationImageStamp(images[0]!)).toBeNull();
});

test("one proposal taking another's place moves the image's stamp and the review tab's", async () => {
  const { version, digests } = await observeSamples(
    "stamp-replaced",
    ["stamp-replaced-a", "stamp-replaced-b"],
    await singleClassVersion("stamp-replaced", "stamp-replaced-v1"),
  );
  const { modelId } = version;
  const [digest, untouched] = digests as [string, string];
  const db = await database();
  const suggest = async (kind: "patch" | "scan", x: number) => {
    const { id } = await createChangeset(modelId, kind, "agent");
    const ids = await appendChanges(
      id,
      digest,
      null,
      kind === "scan"
        ? []
        : [
            {
              type: "add",
              box: {
                id: "suggested",
                class: version.classes[0]!,
                bbox: { x, y: 3, width: 4, height: 6 },
              },
            },
          ],
      "agent",
    );
    if (kind === "scan")
      await db
        .update(changesetImages)
        .set({ kind, scanStatus: "pending" })
        .where(eq(changesetImages.changesetId, id));
    await submitChangeset(id, "agent");
    return ids;
  };
  const image = (of: string) =>
    page(
      async () => (await annotationImage({ modelId, digest: of }))?.stamp,
      () => annotationImageStamp({ modelId, digest: of }),
    );
  const [shown, other] = [image(digest), image(untouched)];
  const review = page(
    async () =>
      (await modelDetail(modelId, account, undefined, "review"))?.stamp,
    () => readModelStamp(modelId, "review"),
  );
  const waiting = async () => {
    const { pendingAi, pendingScan } = (await annotationImage({
      modelId,
      digest,
    }))!.review;
    return [pendingAi.length, pendingScan !== null];
  };
  await other("as uploaded");

  const ids = await suggest("patch", 10);
  expect(await waiting()).toEqual([1, false]);
  await shown("a change waits");
  await review("a change waits");
  await decideImageSuggestions({ modelId, digest }, "reviewer", {
    scope: "focused",
    kind: "reject",
    ids,
    expectedRevisionId: null,
  });
  const [replacement] = await suggest("patch", 40);
  expect(await waiting()).toEqual([1, false]);
  await shown("another change waits in its place");
  await review("another change waits in its place");

  await decideImageSuggestions({ modelId, digest }, "reviewer", {
    scope: "focused",
    kind: "reject",
    ids: [replacement!],
    expectedRevisionId: null,
  });
  await suggest("scan", 0);
  expect(await waiting()).toEqual([0, true]);
  await shown("a scan waits");
  await review("a scan waits");
  await suggest("scan", 0);
  expect(await waiting()).toEqual([0, true]);
  await shown("another scan waits in its place");
  await review("another scan waits in its place");
  await other("another image's proposals", false);
});

test("a run's stamp follows its phases, epochs, failure and the run that blocks it", async () => {
  const modelId = await trainingModel("stamp-training");
  const start = () =>
    createTrainingRun(
      modelId,
      { recipe: STANDARD_RECIPE, targetWorkerId: null, tagIds: [] },
      account,
    );
  const run = await start();
  const load = async () => {
    const detail = await trainingRecordDetail(modelId, run.id, account);
    return detail?.kind === "managed" ? detail.stamp : null;
  };
  const shown = page(load, () => readTrainingRunStamp(modelId, run.id));
  const versions = page(
    async () => (await modelDetail(modelId, account))?.stamp,
    () => readModelStamp(modelId, "versions"),
  );
  const both = async (what: string) => {
    await shown(what);
    await versions(what);
  };
  await both("queued");
  const holder = await trainer("stamp-trainer");
  expect((await claimTrainingRun(holder))?.id).toBe(run.id);
  await both("claimed");
  await enterTrainingPhase(run.id, "training", owner("stamp-trainer"));
  await both("training");
  await recordTrainingEpoch(run.id, epochReport(1), owner("stamp-trainer"));
  await both("an epoch is recorded");
  await failTrainingRun(run.id, "stopped", owner("stamp-trainer"));
  await both("failed");
  const blocking = await start();
  await both("another run blocks it");
  await controlTrainingRun(
    modelId,
    blocking.id,
    blocking.attempt,
    { action: "cancel" },
    account,
  );
  await both("nothing blocks it");
  expect(await readTrainingRunStamp("another-model", run.id)).toBeNull();
});

test("each tab's stamp follows only what that tab shows", async () => {
  const { version, digests } = await observeSamples(
    "stamp-tabs",
    ["stamp-tab-a", "stamp-tab-b"],
    await singleClassVersion("stamp-tabs", "stamp-tab-v1"),
  );
  const { modelId } = version;
  const [digest, untouched] = digests as [string, string];
  const tab = (name: ModelTab) =>
    page(
      async () => (await modelDetail(modelId, account, undefined, name))?.stamp,
      () => readModelStamp(modelId, name),
    );
  const [versions, samples, review] = [
    tab("versions"),
    tab("samples"),
    tab("review"),
  ];
  const tabs = async (what: string, moved: ModelTab[]) => {
    await versions(what, moved.includes("versions"));
    await samples(what, moved.includes("samples"));
    await review(what, moved.includes("review"));
  };
  await tabs("at first", ["versions", "samples", "review"]);

  await seedDetectionResult(
    { versionId: version.id, digest },
    countedImageResult(version, digest, 1),
    ultralyticsWorker,
  );
  await tabs("a sample is read", ["samples"]);

  await analyzedWithDish(untouched);
  await tabs("a dish is analyzed", ["samples"]);

  await agentProposal({ modelId, digest });
  await tabs("a proposal waits", ["samples", "review"]);

  const ref = { modelId, digest: untouched };
  const run = await createAnnotationRun({ ref, input: null, scope: null });
  await tabs("an agent starts", ["review"]);
  await cancelAnnotationRun(ref, run.id);
  await tabs("the agent is stopped", ["review"]);

  expect(
    (await modelDetail(modelId, account, undefined, "experiments"))?.stamp,
  ).toBeNull();
  expect(await readModelStamp(modelId, "experiments")).toBeNull();
});

test("the versions tab follows a candidate's held-out readings", async () => {
  const modelId = await trainingModel("stamp-comparison");
  const versions = page(
    async () => (await modelDetail(modelId, account))?.stamp,
    () => readModelStamp(modelId, "versions"),
  );
  await versions("at first");
  const candidate = await registerTrainedVersion(modelId, "candidate");
  const [read, failed] = await snapshotImages(candidate, [
    { content: "stamp-held-a", split: "val", reviewed: { ungerminated: 2 } },
    { content: "stamp-held-b", split: "val", reviewed: { ungerminated: 1 } },
  ]);
  await versions("a candidate arrives");
  await seedDetectionResult(
    { versionId: candidate.id, digest: read! },
    await countedResult(
      candidate,
      "stamp-held-a",
      { ungerminated: 2 },
      ULTRALYTICS_RUNTIME,
    ),
    { runtime: ULTRALYTICS_RUNTIME },
  );
  await versions("the candidate reads one");
  await seedInferenceTaskFailure(
    { versionId: candidate.id, digest: failed! },
    "unreadable",
  );
  await versions("the candidate fails on the other");
});

test("a heartbeat moves the ages but not the stamp", async () => {
  const reader = { id: account, role: "admin" as const };
  const heartbeat = testHeartbeat("stamp-heartbeat");
  const now = Date.now();
  await recordTestHeartbeat(heartbeat, new Date(now - 20_000));
  const before = await workerPresenceStamp(reader);
  expect((await workerPresenceDetail(reader)).stamp).toBe(before.stamp);
  await recordTestHeartbeat(heartbeat, new Date(now));
  const after = await workerPresenceStamp(reader);
  expect(after.stamp).toBe(before.stamp);
  expect(after.ages["stamp-heartbeat"]).toBeLessThan(
    before.ages["stamp-heartbeat"]!,
  );
  await recordTestHeartbeat(testHeartbeat("stamp-newcomer"));
  expect((await workerPresenceStamp(reader)).stamp).not.toBe(before.stamp);
});

test("inbox progress names the owner's photographs waiting for a dish", async () => {
  const [one, two] = await storeTexts(["stamp-inbox-a", "stamp-inbox-b"]);
  await addInboxPhoto(account, { digest: one!, filename: "a.jpg" });
  await addInboxPhoto(account, { digest: two!, filename: "b.jpg" });
  expect(await inboxProgress(account)).toEqual({
    photos: 2,
    waiting: [one!, two!].sort(),
  });
  await analyzedWithDish(one!);
  expect(await inboxProgress(account)).toEqual({ photos: 2, waiting: [two!] });
  const other = (await signInAs("member")).user.id;
  expect(await inboxProgress(other)).toEqual({ photos: 0, waiting: [] });
});
