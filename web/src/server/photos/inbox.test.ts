import { expect, test } from "bun:test";

import { ImageNotFoundError } from "../../domain/images/errors";
import { discardCancelledRuns } from "../annotation-runs/public";
import { addModelSamples } from "../corpus/public";
import {
  assignObservationImages,
  unassignObservationImage,
} from "../experiments/observation-images";
import { createObservation } from "../experiments/observations";
import { collectImages } from "../images/collection";
import { lockImage } from "../images/public";
import { connect } from "../infra/db/connection";
import { photoInbox } from "../infra/db/schema";
import { signInAs } from "../testing/auth";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import {
  createExperiment,
  INOCULATED,
  observeImages,
  unitsOf,
} from "../testing/experiments";
import { storeTexts } from "../testing/images";
import { addInboxPhoto, listInboxPhotos, removeInboxPhotos } from "./inbox";

const account = async () => (await signInAs("member")).user.id;
test("inbox membership is private and idempotent, sorted by filename, and keeps image blobs alive", async () => {
  const owner = await account(),
    other = await account();
  const [one, two] = await storeTexts(["inbox-keep", "inbox-drop"]);
  const photo = { digest: one!, filename: "dish10.jpg" };
  await addInboxPhoto(owner, photo);
  await addInboxPhoto(owner, { ...photo, filename: "repeat.jpg" });
  await addInboxPhoto(owner, { digest: two!, filename: "dish2.jpg" });
  expect((await listInboxPhotos(owner)).map((row) => row.filename)).toEqual([
    "dish2.jpg",
    "repeat.jpg",
  ]);
  expect(await listInboxPhotos(other)).toEqual([]);
  await addInboxPhoto(other, photo);
  await removeInboxPhotos(other, [two!]);
  await removeInboxPhotos(owner, [two!]);
  expect((await listInboxPhotos(owner)).map((p) => p.digest)).toEqual([one!]);
  await removeInboxPhotos(owner, [one!]);
  const later = new Date(Date.now() + 25 * 3600000);
  const collected = await collectImages(discardCancelledRuns, later);
  expect(collected).toContain(two);
  expect(collected).not.toContain(one);
  await removeInboxPhotos(other, [one!]);
  expect(await collectImages(discardCancelledRuns, later)).toContain(one);
  await expect(addInboxPhoto(owner, photo)).rejects.toBeInstanceOf(
    ImageNotFoundError,
  );
});

test("experiment and corpus placement release only the acting owner's entries", async () => {
  const owner = await account(),
    other = await account();
  const experiment = await createExperiment({
    name: "Inbox placement",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const digests = await storeTexts(["inbox-observation", "inbox-sample"]);
  const photos = digests.map((digest) => ({
    digest,
    filename: `${digest}.jpg`,
  }));
  for (const user of [owner, other])
    for (const photo of photos) await addInboxPhoto(user, photo);
  await assignObservationImages(
    {
      experiment: experiment.id,
      observation: day.id,
      images: [{ unit: units.get("A-1")!, ...photos[0]! }],
    },
    undefined,
    owner,
  );
  expect((await listInboxPhotos(owner)).map((p) => p.digest)).toEqual([
    digests[1]!,
  ]);
  await addModelSamples(
    { model: experiment.modelId, images: [photos[1]!] },
    undefined,
    owner,
  );
  expect(await listInboxPhotos(owner)).toEqual([]);
  expect(await listInboxPhotos(other)).toHaveLength(2);
});

contendedTest(
  "placement releases an inbox addition that already holds the image lock",
  async () => {
    const owner = await account();
    const [digest] = await storeTexts(["inbox-contended"]);
    const photo = { digest: digest!, filename: "inbox-contended.jpg" };
    const other = await connect(testDatabaseUrl!);
    const inserted = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const adding = other.db.transaction(async (db) => {
      await lockImage(photo.digest, db);
      await db.insert(photoInbox).values({
        ownerId: owner,
        imageId: photo.digest,
        filename: photo.filename,
        addedAt: new Date(),
      });
      inserted.resolve();
      await commit.promise;
    });
    try {
      await Promise.race([inserted.promise, adding]);
      const placement = addModelSamples(
        { model: "seed-detector", images: [photo] },
        undefined,
        owner,
      );
      try {
        await waitForLockContention(testDatabaseUrl!);
      } finally {
        commit.resolve();
        await placement;
      }
      expect(await listInboxPhotos(owner)).toEqual([]);
    } finally {
      commit.resolve();
      await adding;
      await other.close();
    }
  },
);

test("removing a placed photo returns it to the chosen account's inbox", async () => {
  const owner = await account();
  const source = await observeImages("return-photo", ["inbox-return"]);
  await unassignObservationImage(source.images[0]!, undefined, owner);
  expect(await listInboxPhotos(owner)).toMatchObject([
    {
      digest: source.digests[0],
      filename: "inbox-return.jpg",
      addedAt: expect.any(String),
    },
  ]);
});
