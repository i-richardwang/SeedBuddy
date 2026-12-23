import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { SEED_DETECTOR } from "../../domain/models/builtins";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import {
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import { storeAnnotation } from "../annotations/documents";
import {
  addModelSamples,
  renameModelTag,
  setSampleSplit,
} from "../corpus/public";
import { storeImage } from "../images/public";
import { database } from "../infra/db/client";
import { models, trainingJobs } from "../infra/db/schema";
import { requireModel, setModelSettings } from "../models/registry";
import { signInAs } from "../testing/auth";
import { reviewedCorpus } from "../testing/corpus";
import {
  analyzedWithDish,
  FIXTURE_COVERAGE,
  imageDigest,
} from "../testing/images";
import { singleClassVersion } from "../testing/models";
import {
  freezeSamples,
  recipe,
  trainer,
  trainingModel,
} from "../testing/training";
import { controlTrainingRun } from "./control";
import { createTrainingRun } from "./runs";
import { readTrainingSnapshot, snapshotForRun } from "./snapshots";

const account = (await signInAs("member")).user.id;

test("snapshot access distinguishes a missing run from a run the worker does not own", async () => {
  const owner = await trainer("snapshot-access-worker");
  await expect(
    snapshotForRun("missing-snapshot-run", owner),
  ).rejects.toBeInstanceOf(TrainingRunNotFoundError);
  const modelId = await trainingModel("snapshot-access-dataset");
  const run = await createTrainingRun(
    modelId,
    { recipe, targetWorkerId: owner.workerId },
    account,
  );
  try {
    await expect(snapshotForRun(run.id, owner)).rejects.toBeInstanceOf(
      TrainingRunConflictError,
    );
  } finally {
    await controlTrainingRun(
      modelId,
      run.id,
      run.attempt,
      {
        action: "cancel",
      },
      account,
    );
  }
});

test("a dish model's snapshot freezes each image's coverage, and keeps it when the model's area changes", async () => {
  const version = await singleClassVersion("dish-snapshot-detector", "dish-v1");
  const settings = {
    model: version.modelId,
    numeratorClasses: SEED_DETECTOR.classes,
    denominatorClasses: SEED_DETECTOR.classes,
    annotation: DEFAULT_MODEL_ANNOTATION,
  };
  await setModelSettings({ ...settings, area: "dish" });
  const {
    version: { modelId },
  } = await reviewedCorpus(
    "dish-snapshot-dataset",
    ["dish-found", "dish-missing"],
    version,
  );
  const found = await imageDigest("dish-found");
  await analyzedWithDish(found);
  const db = await database();

  const framed = await freezeSamples(modelId);
  expect(framed.area).toBe("dish");
  expect(
    Object.fromEntries(framed.images.map((i) => [i.digest, i.coverage])),
  ).toEqual({
    [found]: FIXTURE_COVERAGE,
    [await imageDigest("dish-missing")]: null,
  });
  expect(await freezeSamples(modelId)).toEqual(framed);

  await setModelSettings({ ...settings, area: "image" });
  expect(await readTrainingSnapshot(framed.id, db)).toEqual(framed);
  const whole = await freezeSamples(modelId);
  expect(whole.id).not.toBe(framed.id);
  expect(whole.area).toBe("image");
  expect(whole.images.map((i) => i.coverage)).toEqual([null, null]);
});

test("starting a dish training run settles pending dish analysis before freezing the snapshot", async () => {
  const { default: sharp } = await import("sharp");
  const version = await singleClassVersion("dish-settle-train", "dish-v1");
  await setModelSettings({
    model: version.modelId,
    numeratorClasses: SEED_DETECTOR.classes,
    denominatorClasses: SEED_DETECTOR.classes,
    area: "dish",
    annotation: DEFAULT_MODEL_ANNOTATION,
  });
  const makeDish = async (strokeWidth: number) =>
    (
      await storeImage(
        await sharp(
          Buffer.from(
            `<svg width="1000" height="1000" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><circle cx="500" cy="500" r="350" stroke="black" stroke-width="${strokeWidth}" fill="none"/></svg>`,
          ),
        )
          .png()
          .toBuffer(),
      )
    ).digest;
  const first = await makeDish(8);
  const second = await makeDish(10);
  await addModelSamples({
    model: version.modelId,
    images: [
      { digest: first, filename: "first.jpg" },
      { digest: second, filename: "second.jpg" },
    ],
  });
  await setSampleSplit({
    model: version.modelId,
    digest: first,
    split: "train",
  });
  await setSampleSplit({
    model: version.modelId,
    digest: second,
    split: "val",
  });
  for (const digest of [first, second]) {
    await storeAnnotation(
      { modelId: version.modelId, digest },
      [],
      null,
      "reviewer",
      { kind: "save", complete: true },
    );
  }
  const run = await createTrainingRun(
    version.modelId,
    { recipe, targetWorkerId: null },
    account,
  );
  try {
    const snap = await readTrainingSnapshot(run.snapshotId, await database());
    expect(snap?.area).toBe("dish");
    expect(snap?.images.every((item) => item.coverage !== null)).toBe(true);
  } finally {
    await controlTrainingRun(
      version.modelId,
      run.id,
      run.attempt,
      { action: "cancel" },
      account,
    );
  }
});

test("a snapshot freezes the model's classes, and keeps them when a release has the model declare more", async () => {
  const version = await singleClassVersion("class-snapshot-detector", "v1");
  const {
    version: { modelId },
  } = await reviewedCorpus(
    "class-snapshot-dataset",
    ["class-first", "class-second"],
    version,
  );
  const db = await database();
  const model = await requireModel(version.modelId, db);

  const before = await freezeSamples(modelId);
  expect(before.classes).toEqual(model.classes);

  const grown = [...model.classes, "mouldy"];
  await db
    .update(models)
    .set({ classes: grown })
    .where(eq(models.id, model.id));
  expect(await readTrainingSnapshot(before.id, db)).toEqual(before);
  const after = await freezeSamples(modelId);
  expect(after.id).not.toBe(before.id);
  expect(after.classes).toEqual(grown);
  expect(after.images).toEqual(before.images);
});

test("two runs with identical content share a snapshot and retain their own scope labels", async () => {
  const version = await singleClassVersion("scope-reuse", "v1");
  const model = version.modelId;
  const { tag } = await reviewedCorpus(
    "First scope",
    ["scope-one", "scope-two"],
    version,
  );
  const start = (tagIds?: string[]) =>
    createTrainingRun(model, { tagIds, recipe, targetWorkerId: null }, account);
  const first = await start([tag.id]);
  await controlTrainingRun(
    model,
    first.id,
    first.attempt,
    { action: "cancel" },
    account,
  );
  await renameModelTag({ model, tagId: tag.id, tagName: "Renamed scope" });
  const second = await start();
  await controlTrainingRun(
    model,
    second.id,
    second.attempt,
    { action: "cancel" },
    account,
  );
  expect(second.snapshotId).toBe(first.snapshotId);
  const jobs = await (
    await database()
  )
    .select({ id: trainingJobs.id, label: trainingJobs.scopeLabel })
    .from(trainingJobs)
    .where(eq(trainingJobs.modelId, model));
  expect(Object.fromEntries(jobs.map((j) => [j.id, j.label]))).toMatchObject({
    [first.id]: "First scope",
    [second.id]: "",
  });
});
