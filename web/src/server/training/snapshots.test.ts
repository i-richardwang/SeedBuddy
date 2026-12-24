import { expect, spyOn, test } from "bun:test";
import { and, eq } from "drizzle-orm";

import { SEED_DETECTOR } from "../../domain/models/builtins";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import {
  TrainingRunConflictError,
  TrainingRunNotFoundError,
} from "../../domain/training/errors";
import { storeAnnotation } from "../annotations/documents";
import {
  addModelSamples,
  removeModelSamples,
  renameModelTag,
  setModelSampleSource,
  setSampleSplit,
} from "../corpus/public";
import { createObservation } from "../experiments/observations";
import * as analysis from "../images/analysis-maintenance";
import { storeImage } from "../images/public";
import { database } from "../infra/db/client";
import { modelSamples, models, trainingJobs } from "../infra/db/schema";
import { requireModel, setModelSettings } from "../models/registry";
import { signInAs } from "../testing/auth";
import { reviewedCorpus } from "../testing/corpus";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitsOf,
} from "../testing/experiments";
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
import { activeTrainingRun, createTrainingRun } from "./runs";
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

test.each([
  ["freezes with", 1],
  ["gives up on", Number.POSITIVE_INFINITY],
] as const)(
  "a run %s the photographs that join while others are being looked at",
  async (_, arrivals) => {
    const name = `arrivals-${arrivals}`;
    const { modelId: model } = await singleClassVersion(name, "dish-v1");
    await setModelSettings({
      model,
      numeratorClasses: SEED_DETECTOR.classes,
      denominatorClasses: SEED_DETECTOR.classes,
      area: "dish",
      annotation: DEFAULT_MODEL_ANNOTATION,
    });
    const experiment = await createExperiment({
      model,
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "A", replicates: 6 }],
    });
    const { id: observation } = await createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-08",
      note: "",
    });
    const contents = Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((index) => [`A-${index}`, `${name}-${index}`]),
    );
    const units = await unitsOf(experiment.id);
    await assignImages(experiment.id, observation, units, contents);
    const waiting = await Promise.all(Object.values(contents).map(imageDigest));
    const arrive = async () => {
      const digest = waiting.shift()!;
      await storeAnnotation({ modelId: model, digest }, [], null, "reviewer", {
        kind: "save",
        complete: true,
      });
      return digest;
    };
    const arrived = [await arrive(), await arrive()];
    await setModelSampleSource({
      model,
      experiment: experiment.id,
      enabled: true,
    });
    for (const digest of arrived) await analyzedWithDish(digest);
    // The third is confirmed, and only the run itself finds that it belongs to the samples.
    arrived.push(await arrive());

    let left = arrivals;
    const looking = spyOn(
      analysis,
      "ensureImageDishAnalyzed",
    ).mockImplementation(async (digest) => {
      await analyzedWithDish(digest);
      if (left-- > 0) arrived.push(await arrive());
    });
    try {
      const starting = createTrainingRun(
        model,
        { recipe, targetWorkerId: null },
        account,
      );
      if (arrivals > 1) {
        await expect(starting).rejects.toThrow(/kept changing/);
        expect(looking).toHaveBeenCalledTimes(3);
        expect(await activeTrainingRun(model, await database())).toBeNull();
        return;
      }
      const run = await starting;
      const frozen = await readTrainingSnapshot(
        run.snapshotId,
        await database(),
      );
      expect(
        frozen!.images.map(({ digest, coverage }) => [digest, coverage]),
      ).toEqual(
        [...arrived].sort().map((digest) => [digest, FIXTURE_COVERAGE]),
      );
      expect(arrived).toHaveLength(4);
      await controlTrainingRun(
        model,
        run.id,
        run.attempt,
        { action: "cancel" },
        account,
      );
    } finally {
      looking.mockRestore();
    }
  },
);

test("no snapshot divides a dish, and starting a run puts it back together first", async () => {
  const version = await singleClassVersion("undivided", "v1");
  const model = version.modelId;
  const { digests } = await reviewedCorpus(
    "undivided-samples",
    ["undivided-1", "undivided-2", "undivided-3"],
    version,
  );
  // A second experiment holds the first two photographs of one dish.
  const other = await createExperiment({
    model,
    name: "Undivided again",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(other.id);
  for (const [index, content] of ["undivided-1", "undivided-2"].entries()) {
    const day = await createObservation({
      experiment: other.id,
      observedOn: `2026-08-0${index + 2}`,
      note: "",
    });
    await assignImages(other.id, day.id, units, { "A-1": content });
  }
  const db = await database();
  for (const [index, split] of (["train", "val", "val"] as const).entries())
    await db
      .update(modelSamples)
      .set({ split })
      .where(
        and(
          eq(modelSamples.modelId, model),
          eq(modelSamples.imageId, digests[index]!),
        ),
      );
  await expect(freezeSamples(model)).rejects.toThrow(/validate on dishes/);

  const run = await createTrainingRun(
    model,
    { recipe, targetWorkerId: null },
    account,
  );
  const frozen = await readTrainingSnapshot(run.snapshotId, db);
  const splits = new Map(
    frozen!.images.map(({ digest, split }) => [digest, split]),
  );
  expect(digests.map((digest) => splits.get(digest)!)).toEqual([
    "train",
    "train",
    "val",
  ]);
  await controlTrainingRun(
    model,
    run.id,
    run.attempt,
    { action: "cancel" },
    account,
  );
});

test("no snapshot validates on a dish trained on before, though that photograph left the samples", async () => {
  const version = await singleClassVersion("seen-before", "v1");
  const model = version.modelId;
  const names = ["seen-a", "seen-c", "seen-d", "seen-e"];
  const { digests } = await reviewedCorpus("seen-samples", names, version);
  const [seen, train, validating, apart] = digests as [
    string,
    string,
    string,
    string,
  ];
  for (const [digest, split] of [
    [seen, "train"],
    [train, "train"],
    [validating, "val"],
    [apart, "val"],
  ] as const)
    await setSampleSplit({ model, digest, split });
  const start = () =>
    createTrainingRun(model, { recipe, targetWorkerId: null }, account);
  const cancel = ({ id, attempt }: Awaited<ReturnType<typeof start>>) =>
    controlTrainingRun(model, id, attempt, { action: "cancel" }, account);
  await cancel(await start());
  await removeModelSamples({ model, digests: [seen] });

  // Only now does a second experiment show the two to be one dish.
  const other = await createExperiment({
    model,
    name: "Seen again",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(other.id);
  for (const [index, content] of ["seen-a", "seen-d"].entries()) {
    const day = await createObservation({
      experiment: other.id,
      observedOn: `2026-08-0${index + 2}`,
      note: "",
    });
    await assignImages(other.id, day.id, units, { "A-1": content });
  }
  // The samples themselves divide no dish, so only what was trained on before tells.
  await expect(freezeSamples(model)).rejects.toThrow(/validate on dishes/);
  const run = await start();
  const frozen = await readTrainingSnapshot(run.snapshotId, await database());
  expect(
    new Map(frozen!.images.map(({ digest, split }) => [digest, split])),
  ).toEqual(
    new Map([
      [train, "train"],
      [validating, "train"],
      [apart, "val"],
    ]),
  );
  await cancel(run);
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
