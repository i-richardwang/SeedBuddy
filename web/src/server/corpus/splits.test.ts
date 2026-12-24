import { expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";

import type { ModelVersion } from "../../domain/models/schema";
import type { ImageSplit } from "../../domain/training/schema";
import { discardCancelledRuns } from "../annotation-runs/public";
import { storeAnnotation } from "../annotations/public";
import { createObservation } from "../experiments/observations";
import { unassignObservationImage } from "../experiments/public";
import { collectImages } from "../images/public";
import { validationBenchmark } from "../inference/benchmark";
import { database, queryBatches, transaction } from "../infra/db/client";
import {
  experimentObservationImages,
  imageDishes,
  images,
  modelSamples,
  trainingSnapshotImages,
} from "../infra/db/schema";
import { createModel, lockCorpus } from "../models/public";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  placedDishes,
  recordsOf,
  unitsOf,
} from "../testing/experiments";
import { FIXTURE_EDGE, storeTexts } from "../testing/images";
import { registerTrainedVersion } from "../testing/models";
import { freezeSamples, recipe } from "../testing/training";
import { importTrainingRecord } from "../training/import";
import { controlTrainingRun, createTrainingRun } from "../training/public";
import { readTrainingSnapshot } from "../training/snapshots";
import { listCorpusSamples } from "./records";
import {
  addModelSamples,
  insertLockedSamples,
  removeModelSamples,
} from "./samples";
import { convergeDishSplits, setSampleSplit, setSamplesSplit } from "./splits";
import { reconcileCorpora } from "./subscriptions";

interface DishPhoto {
  unit: string;
  digest: string;
  filename: string;
}

async function detector(id: string) {
  return (await createModel({ id, name: id, classes: ["seed"] })).id;
}

/** An experiment whose units A-1, A-2… are photographed on each given day. */
async function photographedDishes(
  name: string,
  model: string,
  replicates: number,
) {
  const experiment = await createExperiment({
    model,
    name,
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates }],
  });
  const units = await unitsOf(experiment.id);
  const codes = [...units.keys()];
  return async (observedOn: string, days = codes): Promise<DishPhoto[]> => {
    const observation = await createObservation({
      experiment: experiment.id,
      observedOn,
      note: "",
    });
    const contents = Object.fromEntries(
      days.map((code) => [code, `${name}-${code}-${observedOn}`]),
    );
    await assignImages(experiment.id, observation.id, units, contents);
    const digests = await storeTexts(Object.values(contents));
    return digests.map((digest, index) => ({
      unit: days[index]!,
      digest,
      filename: `${days[index]}-${observedOn}.jpg`,
    }));
  };
}

/** Photographs one dish of a new experiment day after day, and answers with what was taken. */
async function photographDish(name: string, model: string, contents: string[]) {
  return (await dishOfDays(name, model, contents)).digests;
}

/** The same, for a test that goes on to take photographs off the dish. */
async function dishOfDays(name: string, model: string, contents: string[]) {
  const experiment = await createExperiment({
    model,
    name,
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  for (const [index, content] of contents.entries()) {
    const observation = await createObservation({
      experiment: experiment.id,
      observedOn: `2026-08-0${index + 2}`,
      note: "",
    });
    await assignImages(experiment.id, observation.id, units, {
      "A-1": content,
    });
  }
  const digests = await storeTexts(contents);
  return {
    experiment: experiment.id,
    digests,
    async remove(...digests: string[]) {
      const { images } = await recordsOf(experiment.id);
      for (const { id, digest } of images)
        if (digests.includes(digest))
          await unassignObservationImage({
            experiment: experiment.id,
            observationImage: id,
          });
    },
  };
}

const addPhotos = (model: string, photos: DishPhoto[]) =>
  addModelSamples({
    model,
    images: photos.map(({ digest, filename }) => ({ digest, filename })),
  });

const add = (model: string, ...digests: string[]) =>
  addModelSamples({
    model,
    images: digests.map((digest) => ({ digest, filename: digest })),
  });

async function sides(model: string, digests: string[]) {
  const splits = new Map(
    (await listCorpusSamples(model)).map((row) => [row.digest, row.split]),
  );
  return digests.map((digest) => splits.get(digest) ?? null);
}

/** The sides each unit's photographs are on. */
async function sidesByUnit(model: string, photos: DishPhoto[]) {
  const splits = await sides(
    model,
    photos.map(({ digest }) => digest),
  );
  return photos.reduce((held, { unit }, index) => {
    const split = splits[index];
    return split
      ? held.set(unit, new Set([...(held.get(unit) ?? []), split]))
      : held;
  }, new Map<string, Set<string>>());
}

/** How many dishes photographs show, by what each says of itself. */
async function dishCount(digests: string[]) {
  const rows = await (
    await database()
  )
    .selectDistinct({ dish: imageDishes.dishId })
    .from(imageDishes)
    .where(inArray(imageDishes.imageId, digests));
  return rows.length;
}

/** Records that a version trained on a photograph, whether or not it is a sample. */
async function trainedOn(version: ModelVersion, digest: string) {
  if (version.source.kind !== "training_run") throw new Error("not trained");
  await (await database()).insert(trainingSnapshotImages).values({
    snapshotId: version.source.snapshotId,
    modelId: version.modelId,
    imageId: digest,
    split: "train",
    annotation: {
      schemaVersion: 1,
      image: { digest, width: FIXTURE_EDGE, height: FIXTURE_EDGE },
      instances: [],
    },
  });
}

const confirm = (modelId: string, digest: string) =>
  storeAnnotation({ modelId, digest }, [], null, "reviewer", {
    kind: "save",
    complete: true,
  });

/** The photographs the model's versions are compared on. */
async function benchmark(model: string) {
  const rows = await (
    await database()
  )
    .select({ digest: sql<string>`image_id` })
    .from(sql`(${validationBenchmark}) held`)
    .where(sql`model_id=${model}`);
  return rows.map(({ digest }) => digest).sort();
}

function trainedOffline(model: string, digests: string[]) {
  return transaction((db) =>
    importTrainingRecord(
      {
        model,
        epochs: [],
        target: {
          kind: "record",
          runId: `offline-${model}`,
          inputs: {
            recipe,
            corpus: {
              description: "Offline training",
              fingerprint: null,
              snapshotId: null,
              trainDigests: digests,
            },
          },
        },
      },
      db,
    ),
  );
}

/** Puts one sample on a side by itself, as nothing in the application does any more. */
async function strand(model: string, digest: string, split: ImageSplit) {
  await (
    await database()
  )
    .update(modelSamples)
    .set({ split })
    .where(
      sql`${modelSamples.modelId}=${model} and ${modelSamples.imageId}=${digest}`,
    );
}

const converge = (model: string) =>
  transaction(async (db) => {
    await lockCorpus(model, db);
    await convergeDishSplits(model, db);
  });

test("one batch keeps every day of a dish on one side and still fills both", async () => {
  const model = await detector("dish-batch");
  const photograph = await photographedDishes("Dish batch", model, 6);
  const photos = [
    ...(await photograph("2026-08-08")),
    ...(await photograph("2026-08-15")),
    ...(await photograph("2026-08-22")),
  ];
  await addPhotos(model, photos);
  const held = await sidesByUnit(model, photos);
  expect([...held.values()].map((side) => side.size)).toEqual(
    Array.from({ length: 6 }, () => 1),
  );
  expect(new Set([...held.values()].flatMap((side) => [...side]))).toEqual(
    new Set(["train", "val"]),
  );
});

test("a later day follows its dish, and one dish alone never fills both sides", async () => {
  const model = await detector("dish-follows");
  const photograph = await photographedDishes("Dish follows", model, 2);
  const first = await photograph("2026-08-08", ["A-1"]);
  const second = await photograph("2026-08-15");
  await addPhotos(model, first);
  await addPhotos(
    model,
    second.filter(({ unit }) => unit === "A-1"),
  );
  expect(await sidesByUnit(model, [...first, ...second])).toEqual(
    new Map([["A-1", new Set(["train"])]]),
  );
  // The second dish is the first independent one, so it opens the validation side.
  await addPhotos(model, second);
  const third = await photograph("2026-08-22");
  await addPhotos(model, third);
  expect(await sidesByUnit(model, [...first, ...second, ...third])).toEqual(
    new Map([
      ["A-1", new Set(["train"])],
      ["A-2", new Set(["val"])],
    ]),
  );
});

test("a new photograph of a dish some run trained on joins training, sample or not", async () => {
  const model = await detector("dish-trained");
  const photograph = await photographedDishes("Dish trained", model, 2);
  const [trained, held] = await photograph("2026-08-08");
  await addPhotos(model, [held!]);
  await setSampleSplit({ model, digest: held!.digest, split: "val" });
  // The trained photograph never joined this corpus; its dish is known all the same.
  await trainedOffline(model, [trained!.digest]);
  const later = await photograph("2026-08-15");
  await addPhotos(model, later);
  expect(await sidesByUnit(model, later)).toEqual(
    new Map([
      ["A-1", new Set(["train"])],
      ["A-2", new Set(["val"])],
    ]),
  );
});

test("units of different experiments split on their own, even under one code", async () => {
  const model = await detector("dish-experiments");
  const one = await photographedDishes("Dish experiment one", model, 1);
  const other = await photographedDishes("Dish experiment two", model, 1);
  const photos = [await one("2026-08-08"), await other("2026-08-08")];
  await addPhotos(model, photos[0]!);
  await addPhotos(model, photos[1]!);
  expect(await sidesByUnit(model, photos[0]!)).toEqual(
    new Map([["A-1", new Set(["train"])]]),
  );
  expect(await sidesByUnit(model, photos[1]!)).toEqual(
    new Map([["A-1", new Set(["val"])]]),
  );
});

test("a manifest's split places a dish that has no side yet, and never divides one", async () => {
  const model = await detector("dish-manifest");
  const photograph = await photographedDishes("Dish manifest", model, 2);
  const first = await photograph("2026-08-08");
  const second = await photograph("2026-08-15");
  await addPhotos(model, [first[0]!]);
  const digests = [second[0]!, first[1]!, second[1]!].map((p) => p.digest);
  await transaction(async (db) => {
    await lockCorpus(model, db);
    await insertLockedSamples(
      model,
      digests.map((digest) => ({ digest, filename: digest, split: "val" })),
      [],
      new Date(),
      db,
    );
  });
  // The first dish trains already, whatever the manifest says of its second photograph.
  expect(await sides(model, digests)).toEqual(["train", "val", "val"]);
});

// The photograph two experiments share is what makes their units one dish. Whether it is itself a
// sample has nothing to do with it.
test("two photographs are of one dish through a third that never joined the samples", async () => {
  const model = await detector("bridge-outside");
  const [a, b] = await photographDish("Bridge X", model, ["ob-a", "ob-b"]);
  const [, c] = await photographDish("Bridge Y", model, ["ob-b", "ob-c"]);
  expect(await dishCount([a!, b!, c!])).toBe(1);

  await add(model, a!, c!);
  expect(await sides(model, [a!, b!, c!])).toEqual(["train", null, "train"]);
  // Apart, each on whichever side the other is not, they would have filled both.
  await setSampleSplit({ model, digest: a!, split: "val" });
  await removeModelSamples({ model, digests: [c!] });
  await add(model, c!);
  expect(await sides(model, [a!, c!])).toEqual(["val", "val"]);
});

test("removing the photograph two experiments share leaves their dish on one side", async () => {
  const model = await detector("bridge-removed");
  const [a, b] = await photographDish("Removed X", model, ["rb-a", "rb-b"]);
  const [, c] = await photographDish("Removed Y", model, ["rb-b", "rb-c"]);
  await add(model, a!, b!);
  await setSampleSplit({ model, digest: a!, split: "val" });
  await removeModelSamples({ model, digests: [b!] });

  await add(model, c!);
  expect(await sides(model, [a!, b!, c!])).toEqual(["val", null, "val"]);
  expect(await setSampleSplit({ model, digest: c!, split: "train" })).toEqual({
    updated: 2,
  });
  expect(await sides(model, [a!, c!])).toEqual(["train", "train"]);
});

test("a validation sample joins training once it turns out to show a dish that trains", async () => {
  const model = await detector("placed-later");
  const version = await registerTrainedVersion(model, "placed-v1");
  const [sampled, trained] = await storeTexts(["pl-sampled", "pl-trained"]);
  const [early, late, apart] = await storeTexts([
    "pl-early",
    "pl-late",
    "pl-apart",
  ]);
  await add(model, sampled!, early!, late!, apart!);
  await setSamplesSplit({
    model,
    digests: [early!, late!, apart!],
    split: "val",
  });
  await setSampleSplit({ model, digest: sampled!, split: "train" });
  for (const digest of [early!, late!, apart!]) await confirm(model, digest);
  await trainedOn(version, trained!);
  expect(await benchmark(model)).toEqual([early!, late!, apart!].sort());

  // One dish holds a training sample, the other a photograph some run trained on.
  await photographDish("Placed beside a sample", model, [
    "pl-sampled",
    "pl-early",
  ]);
  await photographDish("Placed beside a trained photograph", model, [
    "pl-trained",
    "pl-late",
  ]);
  // Even before the samples follow, no version is scored on what it has seen.
  expect(await benchmark(model)).toEqual([early!, apart!].sort());
  await reconcileCorpora();
  expect(await sides(model, [early!, late!, apart!])).toEqual([
    "train",
    "train",
    "val",
  ]);
  expect(await benchmark(model)).toEqual([apart!]);
});

// What a model has seen does not change when the photograph it saw leaves its last unit.
test("a dish trained on never validates again, though no unit holds what was trained on", async () => {
  const model = await detector("dish-forgotten");
  const version = await registerTrainedVersion(model, "forgotten-v1");
  const x = await dishOfDays("Forgotten X", model, ["fg-a", "fg-b"]);
  const y = await dishOfDays("Forgotten Y", model, ["fg-b", "fg-c"]);
  const z = await dishOfDays("Forgotten Z", model, ["fg-c", "fg-d"]);
  const [trained, bridge] = x.digests as [string, string];
  const candidate = z.digests[1]!;
  const [apart, other] = (await storeTexts(["fg-apart", "fg-other"])) as [
    string,
    string,
  ];
  await trainedOn(version, trained);
  await add(model, other, apart, candidate);
  await setSampleSplit({ model, digest: other, split: "train" });
  await setSampleSplit({ model, digest: apart, split: "val" });
  for (const digest of [other, apart, candidate]) await confirm(model, digest);

  const db = await database();
  /** Nothing lets the candidate validate, not even a split that says so. */
  const neverValidates = async () => {
    expect(await dishCount([trained, candidate])).toBe(1);
    expect(await sides(model, [candidate])).toEqual(["train"]);
    await expect(
      setSampleSplit({ model, digest: candidate, split: "val" }),
    ).rejects.toThrow(/was used for training/);
    await strand(model, candidate, "val");
    expect(await benchmark(model)).toEqual([apart]);
    await expect(freezeSamples(model)).rejects.toThrow(/validate on dishes/);
    expect(await reconcileCorpora()).toBe(0);
    expect(await sides(model, [candidate])).toEqual(["train"]);
    // Taken out and added again, it is placed by its dish.
    await removeModelSamples({ model, digests: [candidate] });
    await add(model, candidate);
    expect(await sides(model, [candidate])).toEqual(["train"]);
  };
  await neverValidates();
  await x.remove(bridge);
  await y.remove(bridge);
  await neverValidates();
  await x.remove(trained);
  expect(
    await db.$count(
      experimentObservationImages,
      eq(experimentObservationImages.imageId, trained),
    ),
  ).toBe(0);
  await neverValidates();

  await strand(model, candidate, "val");
  const account = (await signInAs("member")).user.id;
  const run = await createTrainingRun(
    model,
    { recipe, targetWorkerId: null },
    account,
  );
  const frozen = await readTrainingSnapshot(run.snapshotId, db);
  expect(
    new Map(frozen!.images.map(({ digest, split }) => [digest, split])),
  ).toEqual(
    new Map([
      [other, "train"],
      [apart, "val"],
      [candidate, "train"],
    ]),
  );
  await controlTrainingRun(
    model,
    run.id,
    run.attempt,
    { action: "cancel" },
    account,
  );
});

/** Deletes what is stored of photographs nothing holds any more, as a day later would. */
async function collected(...digests: string[]) {
  const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
  const gone = await collectImages(discardCancelledRuns, later);
  for (const digest of digests) expect(gone).toContain(digest);
  expect(
    await (await database()).$count(images, inArray(images.id, digests)),
  ).toBe(0);
}

test("a photograph collected and uploaded again still shows the dish the model trained on", async () => {
  const model = await detector("dish-collected");
  const x = await dishOfDays("Collected X", model, ["co-a", "co-d"]);
  const [a, d] = x.digests as [string, string];
  const [b] = (await storeTexts(["co-b"])) as [string];
  await add(model, a, b);
  await setSampleSplit({ model, digest: a, split: "train" });
  await setSampleSplit({ model, digest: b, split: "val" });
  for (const digest of [a, b]) await confirm(model, digest);
  const account = (await signInAs("member")).user.id;
  /** What a run started now would train and validate on. */
  const trains = async () => {
    const run = await createTrainingRun(
      model,
      { recipe, targetWorkerId: null },
      account,
    );
    await controlTrainingRun(
      model,
      run.id,
      run.attempt,
      { action: "cancel" },
      account,
    );
    const frozen = await readTrainingSnapshot(run.snapshotId, await database());
    return new Map(frozen!.images.map(({ digest, split }) => [digest, split]));
  };
  expect(await trains()).toEqual(
    new Map([
      [a, "train"],
      [b, "val"],
    ]),
  );
  const version = await registerTrainedVersion(model, "collected-v1");
  await trainedOn(version, a);

  await x.remove(d);
  await collected(d);
  expect(await storeTexts(["co-d"])).toEqual([d]);
  expect(await dishCount([a, d])).toBe(1);
  await confirm(model, d);
  await add(model, d);
  expect(await sides(model, [a, b, d])).toEqual(["train", "val", "train"]);
  await expect(
    setSampleSplit({ model, digest: d, split: "val" }),
  ).rejects.toThrow(/was used for training/);
  // Not even a split that says so lets it validate.
  await strand(model, d, "val");
  expect(await benchmark(model)).toEqual([b]);
  await expect(freezeSamples(model)).rejects.toThrow(/validate on dishes/);
  expect(await trains()).toEqual(
    new Map([
      [a, "train"],
      [b, "val"],
      [d, "train"],
    ]),
  );
});

test("dishes that turn out to be one take along the photographs that are no longer stored", async () => {
  const model = await detector("dish-remounted");
  // One dish takes the other's name, whichever is the smaller, so each has a photograph to lose.
  const x = await dishOfDays("Remounted X", model, ["re-a", "re-d"]);
  const y = await dishOfDays("Remounted Y", model, ["re-b", "re-e"]);
  const [a, d] = x.digests as [string, string];
  const [b, e] = y.digests as [string, string];
  await trainedOffline(model, [d]);
  await x.remove(d);
  await y.remove(e);
  // The record of an offline run keeps what it names stored, but nothing needs it to: its dish is known.
  await collected(e);
  const db = await database();
  await db.delete(images).where(eq(images.id, d));
  expect(await dishCount([a, d])).toBe(1);
  expect(await dishCount([b, e])).toBe(1);
  expect(await dishCount([a, b])).toBe(2);

  await dishOfDays("Remounted Z", model, ["re-a", "re-b"]);
  expect(await dishCount([a, b, d, e])).toBe(1);
  // What the run trained on is not stored, and still its dish is kept out of validation.
  await add(model, b);
  expect(await sides(model, [b])).toEqual(["train"]);
  await expect(
    setSampleSplit({ model, digest: b, split: "val" }),
  ).rejects.toThrow(/was used for training/);
  await storeTexts(["re-e"]);
  await add(model, e);
  expect(await sides(model, [e])).toEqual(["train"]);
});

test("a photograph taken off its unit brings its dish along to the next one", async () => {
  const model = await detector("dish-moved");
  const before = await dishOfDays("Moved X", model, ["mv-a", "mv-p"]);
  const [a, p] = before.digests as [string, string];
  await before.remove(p);
  expect(await dishCount([a, p])).toBe(1);
  const other = await dishOfDays("Moved Y", model, ["mv-q"]);
  const [q] = other.digests;
  expect(await dishCount([a, q!])).toBe(2);
  const after = await dishOfDays("Moved Z", model, ["mv-p", "mv-r"]);
  const [, held] = after.digests;
  expect(await dishCount([a, p, held!])).toBe(1);
  expect(await dishCount([a, q!])).toBe(2);

  const rows = await placedDishes(await database()).where(
    inArray(experimentObservationImages.experimentId, [
      before.experiment,
      other.experiment,
      after.experiment,
    ]),
  );
  expect(rows).toHaveLength(4);
  expect(
    new Map(rows.map(({ digest, experiment }) => [digest, experiment])),
  ).toEqual(
    new Map([
      [a, before.experiment],
      [q, other.experiment],
      [p, after.experiment],
      [held, after.experiment],
    ]),
  );
  expect(rows.filter(({ shown, unit }) => shown !== unit)).toEqual([]);
});

test("moving one photograph moves its dish, and one trained on never validates", async () => {
  const model = await detector("dish-moves");
  const photograph = await photographedDishes("Dish moves", model, 2);
  const photos = [
    ...(await photograph("2026-08-08")),
    ...(await photograph("2026-08-15")),
    ...(await photograph("2026-08-22")),
  ];
  const [free, seen] = ["A-1", "A-2"].map((unit) =>
    photos.filter((p) => p.unit === unit).map((p) => p.digest),
  ) as [string[], string[]];
  const [outside, ...rest] = seen;
  await add(model, ...free, ...rest);
  expect(
    await setSampleSplit({ model, digest: free[1]!, split: "val" }),
  ).toEqual({ updated: 3 });
  expect(await sides(model, free)).toEqual(["val", "val", "val"]);

  await trainedOffline(model, [outside!]);
  expect(await sides(model, rest)).toEqual(["train", "train"]);
  await expect(
    setSampleSplit({ model, digest: rest[0]!, split: "val" }),
  ).rejects.toThrow(/dish has a photograph that was used for training/);
  await setSampleSplit({ model, digest: free[0]!, split: "train" });
  expect(
    await setSamplesSplit({
      model,
      digests: [free[0]!, free[2]!, rest[1]!],
      split: "val",
    }),
  ).toEqual({ updated: 3, skipped: 1 });
  expect(await sides(model, [...free, ...rest])).toEqual([
    "val",
    "val",
    "val",
    "train",
    "train",
  ]);
});

test("a photograph removed and added again takes the side its dish is on", async () => {
  const model = await detector("dish-returns");
  const photograph = await photographedDishes("Dish returns", model, 2);
  const [one, two] = await photograph("2026-08-08");
  const [again] = await photograph("2026-08-15");
  await addPhotos(model, [one!, two!, again!]);
  for (const split of ["val", "train"] as const) {
    await setSampleSplit({ model, digest: one!.digest, split });
    await removeModelSamples({ model, digests: [again!.digest] });
    await addPhotos(model, [again!]);
    expect(await sides(model, [one!.digest, again!.digest])).toEqual([
      split,
      split,
    ]);
  }
  // Once trained on, the dish trains even with none of it left among the samples.
  await trainedOffline(model, [one!.digest]);
  await removeModelSamples({ model, digests: [one!.digest, again!.digest] });
  await addPhotos(model, [again!]);
  expect(await sides(model, [again!.digest])).toEqual(["train"]);
});

test("a dish on both sides moves to training as a whole, once", async () => {
  const model = await detector("dish-converges");
  const other = await detector("dish-converges-not");
  const photograph = await photographedDishes("Dish converges", model, 2);
  const photos = [
    ...(await photograph("2026-08-08")),
    ...(await photograph("2026-08-15")),
  ];
  const digests = photos.map(({ digest }) => digest);
  for (const id of [model, other]) {
    await add(id, ...digests);
    await setSamplesSplit({ model: id, digests, split: "val" });
    await strand(id, digests[0]!, "train");
  }
  await converge(model);
  // A-1 is photographs 0 and 2, A-2 the other two.
  const whole: ImageSplit[] = ["train", "val", "train", "val"];
  expect(await sides(model, digests)).toEqual(whole);
  await converge(model);
  expect(await sides(model, digests)).toEqual(whole);
  expect(await sides(other, digests)).toEqual(["train", "val", "val", "val"]);
});

test("a photograph no experiment holds is a dish of its own", async () => {
  const model = await detector("dish-alone");
  const digests = await storeTexts(["alone-1", "alone-2", "alone-3"]);
  await add(model, ...digests);
  expect(await dishCount(digests)).toBe(0);
  await setSamplesSplit({ model, digests, split: "val" });
  expect(
    await setSampleSplit({ model, digest: digests[1]!, split: "train" }),
  ).toEqual({ updated: 1 });
  await converge(model);
  expect(await sides(model, digests)).toEqual(["val", "train", "val"]);
});

test("one write takes more samples than a statement has room for", async () => {
  const model = await detector("dish-many");
  // Five values a sample, and PostgreSQL binds at most 65,535 in a statement.
  const count = 14_000;
  const db = await database();
  const digestAt = (index: number) => index.toString(16).padStart(64, "0");
  await db.execute(
    sql`insert into images(id,width,height,bytes,received_at)
      select lpad(to_hex(i), 64, '0'), 1, 1, 1, now() from generate_series(1, ${count}::int) i`,
  );
  const digests = Array.from({ length: count }, (_, i) => digestAt(i + 1));
  await transaction(async (tx) => {
    await lockCorpus(model, tx);
    expect(
      await insertLockedSamples(
        model,
        digests.map((digest) => ({ digest, filename: "photo.jpg" })),
        [],
        new Date(),
        tx,
      ),
    ).toEqual({ added: count, existing: 0 });
  });
  await converge(model);
  expect(await setSamplesSplit({ model, digests, split: "val" })).toEqual({
    updated: count,
    skipped: 0,
  });
  expect(await removeModelSamples({ model, digests })).toEqual({
    removed: count,
    absent: 0,
  });
  // Without their bytes, they would be in the way of every test that looks for images to analyze.
  for (const batch of queryBatches(digests))
    await db.delete(images).where(inArray(images.id, batch));
}, 60_000);
