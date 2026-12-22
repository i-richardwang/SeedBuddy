import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { blobExists, listBlobs, putImmutableBlob } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import {
  modelUploads,
  modelVersions,
  trainingJobs,
  workerSessions,
} from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { collectUnreferencedModelWeights } from "../models/public";
import { signInAs } from "../testing/auth";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import { completionFrom, trainingBundle } from "../testing/model-bundle";
import {
  publication,
  recipe,
  trainer,
  trainingModel,
} from "../testing/training";
import { saveTrainingArtifactPart } from "./artifacts";
import { collectTrainingArtifactParts } from "./collection";
import { controlTrainingRun } from "./control";
import { completeTrainingRun } from "./publication";
import { claimTrainingRun, createTrainingRun } from "./runs";
import { readTrainingSnapshot } from "./snapshots";

const account = (await signInAs("member")).user.id;

async function preparedPublication(name: string) {
  const modelId = await trainingModel(name);
  const owner = await trainer(`${name}-worker`);
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: owner.workerId },
    account,
  );
  expect((await claimTrainingRun(owner))?.id).toBe(run.id);
  const db = await database();
  const snapshot = (await readTrainingSnapshot(run.snapshotId, db))!;
  const weights = new TextEncoder().encode(name);
  const bundle = completionFrom(
    trainingBundle(weights, publication, snapshot.classes, snapshot.id),
  );
  await saveTrainingArtifactPart(
    run.id,
    {
      upload: bundle.weights,
      part: 0,
      digest: contentDigest(weights),
      bytes: weights,
    },
    owner,
  );
  const storage = async () => ({
    uploads: await db
      .select()
      .from(modelUploads)
      .where(eq(modelUploads.modelId, run.modelId)),
    blobs: (await listBlobs("model-weights/")).sort(),
  });
  return { modelId, owner, run, bundle, db, storage };
}

test.each([
  "cancelled",
  "paused",
  "expired",
  "superseded",
  "foreign-worker",
] as const)(
  "%s publication is refused before creating uploads or writing weights",
  async (reason) => {
    const { modelId, owner, run, bundle, db, storage } =
      await preparedPublication(`publication-${reason}`);
    let sender = owner;
    if (
      reason === "cancelled" ||
      reason === "paused" ||
      reason === "superseded"
    ) {
      await controlTrainingRun(
        modelId,
        run.id,
        1,
        {
          action: reason === "cancelled" ? "cancel" : "pause",
        },
        account,
      );
      if (reason === "superseded") {
        await controlTrainingRun(
          modelId,
          run.id,
          1,
          {
            action: "resume",
            targetWorkerId: owner.workerId,
            restart: true,
          },
          account,
        );
        expect((await claimTrainingRun(owner))?.attempt).toBe(2);
      }
    } else if (reason === "expired") {
      await db
        .update(workerSessions)
        .set({ leaseExpiresAt: new Date(0) })
        .where(eq(workerSessions.workerId, owner.workerId));
    } else {
      sender = await trainer("publication-foreign-sender");
    }
    const before = await storage();
    await expect(completeTrainingRun(run.id, bundle, sender)).rejects.toThrow(
      /not owned/,
    );
    expect(await storage()).toEqual(before);
    if (reason !== "cancelled") {
      await controlTrainingRun(
        modelId,
        run.id,
        reason === "superseded" ? 2 : 1,
        { action: "cancel" },
        account,
      );
    }
  },
);

test("trained weights outlive collection only once a version roots them", async () => {
  const { owner, run, bundle } = await preparedPublication("publication-gc");
  const key = `model-weights/${bundle.weights.digest}`;
  const soon = new Date();
  const afterGrace = new Date(soon.getTime() + 10 * 60 * 1000);
  // What a publication leaves behind when its transaction never commits.
  await putImmutableBlob(key, new TextEncoder().encode("publication-gc"));
  expect(await collectUnreferencedModelWeights(soon)).not.toContain(key);
  expect(await collectUnreferencedModelWeights(afterGrace)).toContain(key);
  expect(await blobExists(key)).toBeFalse();

  await completeTrainingRun(run.id, bundle, owner);
  expect(await collectUnreferencedModelWeights(afterGrace)).not.toContain(key);
  expect(await blobExists(key)).toBeTrue();
});

contendedTest(
  "weights are stored before publication locks the run",
  async () => {
    const { owner, run, bundle, db } = await preparedPublication(
      "publication-outside",
    );
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const lock = db.transaction(async (tx) => {
      await tx
        .select({ id: trainingJobs.id })
        .from(trainingJobs)
        .where(eq(trainingJobs.id, run.id))
        .for("update");
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, lock]);
    const publishing = completeTrainingRun(run.id, bundle, owner);
    try {
      await waitForLockContention(testDatabaseUrl!);
      expect(
        await blobExists(`model-weights/${bundle.weights.digest}`),
      ).toBeTrue();
    } finally {
      release.resolve();
      await Promise.all([lock, publishing]);
    }
    expect((await publishing).state.status).toBe("succeeded");
  },
);

contendedTest(
  "weights swept before publication holds their lock are stored again, never left dangling",
  async () => {
    const name = "publication-swept";
    const { owner, run, bundle, db } = await preparedPublication(name);
    const key = `model-weights/${bundle.weights.digest}`;
    const holdRun = () => {
      const held = Promise.withResolvers<string>();
      const release = Promise.withResolvers<void>();
      const done = db.transaction(async (tx) => {
        const [row] = await tx
          .select({ status: trainingJobs.status })
          .from(trainingJobs)
          .where(eq(trainingJobs.id, run.id))
          .for("update");
        held.resolve(row!.status);
        await release.promise;
      });
      done.catch(held.reject);
      return { held: held.promise, release: release.resolve, done };
    };
    const first = holdRun();
    await first.held;
    // An earlier attempt left the same weights behind long ago.
    await putImmutableBlob(key, new TextEncoder().encode(name));
    const publishing = completeTrainingRun(run.id, bundle, owner);
    const afterGrace = new Date(Date.now() + 10 * 60 * 1000);
    let second: ReturnType<typeof holdRun> | undefined;
    try {
      await waitForLockContention(testDatabaseUrl!);
      expect(await collectUnreferencedModelWeights(afterGrace)).toContain(key);
      // Queued behind the publication, so it sees what that transaction left.
      second = holdRun();
      await waitForLockContention(testDatabaseUrl!, 2);
      first.release();
      expect(await second.held).toBe("running");
      expect(
        await db.$count(modelVersions, eq(modelVersions.weightsKey, key)),
      ).toBe(0);
      await waitForLockContention(testDatabaseUrl!);
      expect(await blobExists(key)).toBeTrue();
    } finally {
      first.release();
      second?.release();
      await Promise.all([first.done, second?.done, publishing]);
    }
    expect((await publishing).state.status).toBe("succeeded");

    const parts = await collectTrainingArtifactParts();
    expect(parts.some((part) => part.includes(run.id))).toBeTrue();
    expect(await collectUnreferencedModelWeights(afterGrace)).not.toContain(
      key,
    );
    expect(await blobExists(key)).toBeTrue();
    // A repeated completion needs neither the parts nor another upload.
    expect(await completeTrainingRun(run.id, bundle, owner)).toEqual(
      await publishing,
    );
  },
);

test("completed publication retries and conflicts leave upload storage unchanged", async () => {
  const { owner, run, bundle, storage } =
    await preparedPublication("publication-retry");
  const completed = await completeTrainingRun(run.id, bundle, owner);
  const before = await storage();
  expect(before.uploads).toHaveLength(0);
  expect(before.blobs).toContain(`model-weights/${bundle.weights.digest}`);
  expect(await completeTrainingRun(run.id, bundle, owner)).toEqual(completed);
  expect(await storage()).toEqual(before);
  await expect(
    completeTrainingRun(
      run.id,
      {
        ...bundle,
        inference: { ...bundle.inference, confidence: 0.7 },
      },
      owner,
    ),
  ).rejects.toThrow(/different contents/);
  await expect(
    completeTrainingRun(run.id, bundle, { ...owner, attempt: 2 }),
  ).rejects.toThrow(/superseded/);
  expect(await storage()).toEqual(before);
});

test("a bundle must read in the mode its snapshot was framed for", async () => {
  const { modelId, owner, run, bundle } =
    await preparedPublication("publication-mode");
  expect(bundle.inference.area).toBe("image");
  const framed = {
    ...bundle,
    inference: { ...bundle.inference, area: "dish" as const },
  };
  await expect(completeTrainingRun(run.id, framed, owner)).rejects.toThrow(
    /area differs/,
  );
  await controlTrainingRun(modelId, run.id, 1, { action: "cancel" }, account);
});
