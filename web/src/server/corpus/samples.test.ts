import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { instancesFromDetection } from "../../domain/annotation/detection";
import {
  insertImportedAnnotations,
  storeAnnotation,
} from "../annotations/documents";
import { createObservation } from "../experiments/observations";
import { recordCultureEvents } from "../experiments/public";
import { markImageUnclear } from "../images/public";
import { storeImage } from "../images/store";
import { transaction } from "../infra/db/client";
import { createModel, deleteModel, lockCorpus } from "../models/public";
import { modelDetail } from "../queries/public";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import { observeSamples, reviewedCorpus } from "../testing/corpus";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observeImages,
  unitsOf,
} from "../testing/experiments";
import { FIXTURE_EDGE, resultFor, storeTexts } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { singleClassVersion } from "../testing/models";
import {
  readAnnotation,
  readImageRecord,
  storedDetection,
} from "../testing/records";
import { freezeSamples, recipe } from "../testing/training";
import { testHeartbeat } from "../testing/workers";
import { importTrainingRecord } from "../training/import";
import { listCorpusSamples } from "./records";
import {
  addModelSamples,
  insertLockedSamples,
  removeModelSamples,
  setSampleSplit,
  setSamplesSplit,
} from "./samples";
import { createModelTag, deleteModelTag, renameModelTag } from "./tags";

const worker = testHeartbeat("corpus-worker");
test("a source that is not an image is not stored", async () => {
  await expect(storeImage(new TextEncoder().encode("notes"))).rejects.toThrow(
    /JPEG, PNG, or TIFF/,
  );
  await expect(storeImage(new Uint8Array())).rejects.toThrow(/empty/);
});

test("removes the membership; the review and the detection stay with the image", async () => {
  const { version, digests } = await observeSamples("rm", ["rm-bytes"]);
  const digest = digests[0]!;
  const ref = { model: version.modelId, digest };
  const target = { versionId: version.id, digest };
  const result = await resultFor(version, "rm-bytes");
  await seedDetectionResult(target, result, worker);
  await storeAnnotation(
    { digest, modelId: version.modelId },
    instancesFromDetection(result),
    null,
  );

  expect(
    await removeModelSamples({ model: version.modelId, digests: [digest] }),
  ).toMatchObject({ removed: 1, absent: 0 });
  expect(await readImageRecord(ref)).toBeNull();
  expect(
    await readAnnotation({ digest, modelId: version.modelId }),
  ).not.toBeNull();
  expect(await storedDetection(target)).toEqual(result);
  expect(
    await removeModelSamples({ model: version.modelId, digests: [digest] }),
  ).toMatchObject({ removed: 0, absent: 1 });
});

test("a previously trained image stays locked across removal, reupload and tag deletion", async () => {
  const { version, tag } = await reviewedCorpus(
    "spring",
    ["history-one", "history-two", "history-three"],
    await singleClassVersion("lock-test", "one"),
  );
  const model = version.modelId;
  const snap = await freezeSamples(model, [tag.id]);
  const digest = snap.images.find((i) => i.split === "train")!.digest;
  const change = () => setSampleSplit({ model, digest, split: "val" });
  await expect(change()).rejects.toMatchObject({ category: "conflict" });
  await deleteModelTag({ model, tagId: tag.id });
  await removeModelSamples({ model, digests: [digest] });
  await addModelSamples({ model, images: [{ digest, filename: "again.jpg" }] });
  expect(
    (await listCorpusSamples(model)).find((i) => i.digest === digest),
  ).toMatchObject({ split: "train", splitLocked: true, tags: [] });
  await expect(change()).rejects.toMatchObject({ category: "conflict" });
  expect((await freezeSamples(model)).id).toBe(snap.id);
  const unlocked = snap.images.find((i) => i.split === "val")!.digest;
  expect(
    await setSamplesSplit({
      model,
      digests: [digest, unlocked],
      split: "train",
    }),
  ).toEqual({ updated: 2, skipped: 0 });
  expect(
    (await listCorpusSamples(model)).find((i) => i.digest === unlocked)?.split,
  ).toBe("train");
  expect(
    await setSamplesSplit({
      model,
      digests: [digest, unlocked],
      split: "val",
    }),
  ).toEqual({ updated: 1, skipped: 1 });
  expect(
    (await listCorpusSamples(model)).find((i) => i.digest === unlocked)?.split,
  ).toBe("val");
  expect(
    (await listCorpusSamples(model)).find((i) => i.digest === digest)?.split,
  ).toBe("train");
});
test("direct uploads work before the first experiment or version and empty tags never block deletion", async () => {
  const { id: model } = await createModel({
    id: "cold-corpus",
    name: "Cold corpus",
    classes: ["seed"],
  });
  await createModelTag({ model, tagName: "冬季 2" });
  const [digest] = await storeTexts(["cold-corpus-image"]);
  const request = {
    model,
    images: [{ digest: digest!, filename: "first.jpg" }],
  };
  const results = await Promise.all([
    addModelSamples(request),
    addModelSamples(request),
  ]);
  expect(results.map((r) => r.added).sort()).toEqual([0, 1]);
  await expect(deleteModel({ model })).rejects.toMatchObject({
    category: "conflict",
  });
  await removeModelSamples({ model, digests: [digest!] });
  await deleteModel({ model });
});
test("sources from another model cannot join the corpus", async () => {
  const observed = await observeSamples("foreign-source", [
    "foreign-source-photo",
  ]);
  const { id: model } = await createModel({
    id: "other-corpus",
    name: "Other corpus",
    classes: ["seed"],
  });
  await expect(
    addModelSamples({ model, images: observed.images, tagName: "foreign" }),
  ).rejects.toMatchObject({ category: "invalid_request" });
  await expect(
    addModelSamples({
      model,
      images: [
        {
          experiment: observed.experiment.id,
          observationImage: crypto.randomUUID(),
        },
      ],
    }),
  ).rejects.toMatchObject({ code: "experiment_observation_image_not_found" });
});

test("a tag can take the model ID at creation or rename", async () => {
  const { id: model } = await createModel({
    id: "tag-identity",
    name: "Tag identity",
    classes: ["seed"],
  });
  const tag = await createModelTag({ model, tagName: model });
  await renameModelTag({ model, tagId: tag.id, tagName: "ordinary" });
  expect(
    await renameModelTag({
      model,
      tagId: tag.id,
      tagName: model.toUpperCase(),
    }),
  ).toEqual({ id: tag.id, name: model.toUpperCase() });
});

contendedTest(
  "corpus serialization allows a concurrent annotation revision and head to acquire FK key-share locks",
  async () => {
    const { id: model } = await createModel({
      id: "corpus-annotation-lock",
      name: "Corpus annotation lock",
      classes: ["seed"],
    });
    const [digest] = await storeTexts(["corpus-fk-photo"]);
    await transaction(async (corpus) => {
      await lockCorpus(model, corpus);
      await transaction(async (writer) => {
        await writer.execute(sql`set local lock_timeout = '2s'`);
        await insertImportedAnnotations(
          model,
          [
            {
              schemaVersion: 1,
              image: {
                digest: digest!,
                width: FIXTURE_EDGE,
                height: FIXTURE_EDGE,
              },
              instances: [],
            },
          ],
          new Date(),
          writer,
        );
      });
    });
  },
);

test("incremental uploads fill both splits and snapshots respect an explicit all-training selection", async () => {
  const { id: model } = await createModel({
    id: "incremental-splits",
    name: "Incremental splits",
    classes: ["seed"],
  });
  const digests = await storeTexts(["split-first", "split-second"]);
  for (const digest of digests) {
    await addModelSamples({ model, images: [{ digest, filename: digest }] });
    await storeAnnotation({ modelId: model, digest }, [], null, "reviewer", {
      kind: "save",
      complete: true,
    });
  }
  const splits = async () =>
    Object.fromEntries(
      (await listCorpusSamples(model)).map((sample) => [
        sample.digest,
        sample.split,
      ]),
    );
  expect(await splits()).toEqual({
    [digests[0]!]: "train",
    [digests[1]!]: "val",
  });
  await setSampleSplit({ model, digest: digests[1]!, split: "train" });
  await expect(freezeSamples(model)).rejects.toThrow("no validation image");
  expect(await splits()).toEqual({
    [digests[0]!]: "train",
    [digests[1]!]: "train",
  });
});

function importOfflineImages(model: string, digests: string[]) {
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

test("offline training membership locks existing validation samples and later additions to train", async () => {
  const { id: model } = await createModel({
    id: "offline-splits",
    name: "Offline splits",
    classes: ["seed"],
  });
  const [existing, later] = await storeTexts([
    "already-validation",
    "added-after-import",
  ]);
  const add = (digest: string) =>
    addModelSamples({ model, images: [{ digest, filename: digest }] });
  await add(existing!);
  await setSampleSplit({ model, digest: existing!, split: "val" });
  await importOfflineImages(model, [existing!, later!]);
  await add(later!);
  expect(
    (await listCorpusSamples(model)).map(({ split, splitLocked }) => ({
      split,
      splitLocked,
    })),
  ).toEqual([
    { split: "train", splitLocked: true },
    { split: "train", splitLocked: true },
  ]);
});

contendedTest(
  "offline import waits for a split edit and reconciles the committed split",
  async () => {
    const { id: model } = await createModel({
      id: "offline-split-race",
      name: "Concurrent split",
      classes: ["seed"],
    });
    const [digest] = await storeTexts(["concurrent-offline-split"]);
    await addModelSamples({
      model,
      images: [{ digest: digest!, filename: "photo.jpg" }],
    });
    let importing: Promise<unknown> | undefined;
    try {
      await transaction(async (writer) => {
        await setSampleSplit({ model, digest: digest!, split: "val" }, writer);
        importing = importOfflineImages(model, [digest!]);
        await waitForLockContention(testDatabaseUrl!);
      });
    } finally {
      await importing;
    }
    expect((await listCorpusSamples(model))[0]).toMatchObject({
      split: "train",
      splitLocked: true,
    });
    await expect(
      setSampleSplit({ model, digest: digest!, split: "val" }),
    ).rejects.toMatchObject({ category: "conflict" });
  },
);

test("hash assignments that already cover both splits keep their original sides", async () => {
  const { id: model } = await createModel({
    id: "hash-split",
    name: "Hash split",
    classes: ["seed"],
  });
  const digests = ["00000000", "00000001", "00000002"].map((prefix) =>
    prefix.padEnd(64, "f"),
  );
  await transaction(async (db) => {
    for (const digest of digests)
      await db.execute(
        sql`insert into images(id,width,height,bytes,received_at) values(${digest},1,1,1,now())`,
      );
  });
  await addModelSamples({
    model,
    images: digests.map((digest) => ({ digest, filename: digest })),
  });
  expect((await listCorpusSamples(model)).map((row) => row.split)).toEqual([
    "val",
    "train",
    "train",
  ]);
});

test("the experiment picker and bulk import apply temporal culture-event exclusions", async () => {
  const version = await singleClassVersion("bulk-eligible", "first");
  const source = await observeImages(
    "Bulk eligible",
    ["bulk-good", "bulk-unclear", "bulk-contaminated-d1", "bulk-harvested-d1"],
    version,
  );
  const experiment = source.experiment.id;
  const units = await unitsOf(experiment);
  const day2 = await createObservation({
    experiment,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment, day2.id, units, {
    "Test-1": "bulk-good-d2",
    "Test-3": "bulk-contaminated-d2",
  });
  await markImageUnclear({ digest: source.digests[1]! });
  // Day-2 contamination keeps Day-1 photo (Test-3) while excluding Day-2 photo.
  await recordCultureEvents({
    experiment,
    observation: day2.id,
    units: [units.get("Test-3")!],
    type: "contaminated",
  });
  // Day-1 harvest keeps the Day-1 photo (Test-4) inclusive of harvest day.
  await recordCultureEvents({
    experiment,
    observation: source.observation.id,
    units: [units.get("Test-4")!],
    type: "harvested",
  });
  const picker = async () =>
    (
      await modelDetail(version.modelId, "reader", undefined, "samples")
    )?.experiments.map((item) => item.id);
  expect(await picker()).toContain(experiment);
  expect(
    await addModelSamples({ model: version.modelId, images: { experiment } }),
  ).toMatchObject({ added: 4 });
  const imported = (await listCorpusSamples(version.modelId)).map(
    (item) => item.digest,
  );
  expect(imported).toContain(source.digests[0]!);
  expect(imported).not.toContain(source.digests[1]!);
  expect(imported).toContain(source.digests[2]!);
  expect(imported).toContain(source.digests[3]!);

  // Marking all remaining eligible photos unclear removes the experiment from the picker.
  for (const digest of imported) await markImageUnclear({ digest });
  expect(await picker()).not.toContain(experiment);
});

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
  return async (observedOn: string, days = codes) => {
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

async function detector(id: string) {
  return (await createModel({ id, name: id, classes: ["seed"] })).id;
}

type DishPhoto = { unit: string; digest: string; filename: string };

const addPhotos = (model: string, photos: DishPhoto[]) =>
  addModelSamples({
    model,
    images: photos.map(({ digest, filename }) => ({ digest, filename })),
  });

/** The sides each unit's photographs are on. */
async function sidesByUnit(model: string, photos: DishPhoto[]) {
  const splits = new Map(
    (await listCorpusSamples(model)).map((row) => [row.digest, row.split]),
  );
  return photos.reduce((sides, { unit, digest }) => {
    const split = splits.get(digest);
    return split
      ? sides.set(unit, new Set([...(sides.get(unit) ?? []), split]))
      : sides;
  }, new Map<string, Set<string>>());
}

test("one batch keeps every day of a dish on one side and still fills both", async () => {
  const model = await detector("dish-batch");
  const photograph = await photographedDishes("Dish batch", model, 6);
  const photos = [
    ...(await photograph("2026-08-08")),
    ...(await photograph("2026-08-15")),
    ...(await photograph("2026-08-22")),
  ];
  await addPhotos(model, photos);
  const sides = await sidesByUnit(model, photos);
  expect([...sides.values()].map((side) => side.size)).toEqual(
    Array.from({ length: 6 }, () => 1),
  );
  expect(new Set([...sides.values()].flatMap((side) => [...side]))).toEqual(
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

test("a dish with photographs on both sides, or one a run trained on, takes new ones to training", async () => {
  const model = await detector("dish-trained");
  const photograph = await photographedDishes("Dish trained", model, 3);
  const [split, trained, held] = await photograph("2026-08-08");
  const day2 = await photograph("2026-08-15");
  await addPhotos(model, [split!, held!, day2[0]!]);
  for (const { digest } of [split!, held!])
    await setSampleSplit({ model, digest, split: "val" });
  await setSampleSplit({ model, digest: day2[0]!.digest, split: "train" });
  // The trained photograph never joined this corpus; its dish is known all the same.
  await importOfflineImages(model, [trained!.digest]);
  await addPhotos(model, day2);
  const day3 = await photograph("2026-08-22");
  await addPhotos(model, day3);
  expect(await sidesByUnit(model, day3)).toEqual(
    new Map([
      ["A-1", new Set(["train"])],
      ["A-2", new Set(["train"])],
      ["A-3", new Set(["val"])],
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

test("a photograph shared by two experiments puts both dishes on one side", async () => {
  const model = await detector("dish-shared");
  const [one, two] = await Promise.all(
    ["Dish shared one", "Dish shared two"].map((name) =>
      createExperiment({ model, name, inoculatedOn: INOCULATED }),
    ),
  );
  const photos: DishPhoto[] = [];
  for (const [experiment, days] of [
    [one!, ["dish-shared-own-1", "dish-shared-common"]],
    [two!, ["dish-shared-common", "dish-shared-own-2"]],
  ] as const) {
    const units = await unitsOf(experiment.id);
    for (const [index, content] of days.entries()) {
      const observation = await createObservation({
        experiment: experiment.id,
        observedOn: `2026-08-0${8 + index}`,
        note: "",
      });
      await assignImages(experiment.id, observation.id, units, {
        "A-1": content,
      });
      const [digest] = await storeTexts([content]);
      photos.push({ unit: "both", digest: digest!, filename: content });
    }
  }
  await addPhotos(model, photos);
  expect(await sidesByUnit(model, photos)).toEqual(
    new Map([["both", new Set(["train"])]]),
  );
});

test("a manifest's own split wins over the dish", async () => {
  const model = await detector("dish-explicit");
  const photograph = await photographedDishes("Dish explicit", model, 1);
  const first = await photograph("2026-08-08");
  const second = await photograph("2026-08-15");
  await addPhotos(model, first);
  await transaction(async (db) => {
    await lockCorpus(model, db);
    await insertLockedSamples(
      model,
      second.map(({ digest, filename }) => ({
        digest,
        filename,
        split: "val" as const,
      })),
      [],
      new Date(),
      db,
    );
  });
  expect(await sidesByUnit(model, [...first, ...second])).toEqual(
    new Map([["A-1", new Set(["train", "val"])]]),
  );
});
