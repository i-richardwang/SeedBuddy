import { describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import {
  cancelAnnotationRun,
  createAnnotationRun,
  discardCancelledRuns,
  nextAnnotationTask,
} from "../annotation-runs/public";
import { savePreview } from "../annotation-runs/tasks";
import { addModelSamples, removeModelSamples } from "../corpus/public";
import { createObservation } from "../experiments/observations";
import { unassignObservationImage } from "../experiments/public";
import { blobExists, listBlobs, putImmutableBlob } from "../infra/blobs/store";
import { database, transaction } from "../infra/db/client";
import { annotationPreviews, imageDishes } from "../infra/db/schema";
import { createModel } from "../models/public";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observeImages,
  unitsOf,
} from "../testing/experiments";
import { imageBytes, imageDigest, storeTexts } from "../testing/images";
import { trainedVersion } from "../testing/models";
import { recipe } from "../testing/training";
import { importTrainingRecord } from "../training/import";
import { collectImages } from "./collection";
import { canonicalize } from "./ingest";
import { imageBlobKey, imagePreviewKey, imageRegionsPrefix } from "./keys";
import { readImageRegion } from "./regions";
import { storeImage } from "./store";
import { markImageUnclear } from "./unclear";

describe("collection", () => {
  const later = () => new Date(Date.now() + 25 * 60 * 60 * 1000);

  test("keeps unclaimed bytes while an observation is still being submitted", async () => {
    const { digest } = await storeImage(await imageBytes("waiting"));
    expect(await collectImages(discardCancelledRuns)).not.toContain(digest);
    expect(await blobExists(imageBlobKey(digest))).toBe(true);
  });

  test("collects images no observation claimed", async () => {
    const image = await storeImage(await imageBytes("abandoned"));
    const { digest } = image;
    await readImageRegion(
      image,
      { coreSize: 512, halo: 32, displayScale: 1 },
      "tile-000-000",
      null,
      null,
    );
    expect(
      (await listBlobs(imageRegionsPrefix(digest))).length,
    ).toBeGreaterThan(0);
    expect(await collectImages(discardCancelledRuns, later())).toContain(
      digest,
    );
    expect(await blobExists(imageBlobKey(digest))).toBe(false);
    expect(await blobExists(imagePreviewKey(digest))).toBe(false);
    expect(await listBlobs(imageRegionsPrefix(digest))).toEqual([]);
  });

  test("an observation keeps its images", async () => {
    const { digests } = await observeImages("kept images", ["kept"]);
    const frame = await canonicalize(await imageBytes("kept"));
    const evidence = await readImageRegion(
      frame,
      { coreSize: 512, halo: 32, displayScale: 1 },
      "tile-000-000",
      null,
      null,
    );
    const obsolete = `${imageRegionsPrefix(frame.digest)}old/tile.png`;
    await putImmutableBlob(obsolete, "obsolete");
    expect(await collectImages(discardCancelledRuns, later())).not.toContain(
      digests[0],
    );
    expect(await blobExists(obsolete)).toBe(false);
    expect(await blobExists(imageBlobKey(digests[0]!))).toBe(true);
    expect(await blobExists(evidence.key)).toBe(true);
  });

  test("collects an immutable object whose Image transaction never committed", async () => {
    const orphan = await canonicalize(await imageBytes("orphan"));
    await putImmutableBlob(imageBlobKey(orphan.digest), orphan.bytes);
    const evidence = await readImageRegion(
      orphan,
      { coreSize: 512, halo: 32, displayScale: 1 },
      "tile-000-000",
      null,
      null,
    );

    expect(await collectImages(discardCancelledRuns)).not.toContain(
      orphan.digest,
    );
    expect(await blobExists(imageBlobKey(orphan.digest))).toBe(true);
    expect(await collectImages(discardCancelledRuns, later())).toContain(
      orphan.digest,
    );
    expect(await blobExists(imageBlobKey(orphan.digest))).toBe(false);
    expect(await blobExists(evidence.key)).toBe(false);
  });
});

test("an unclear mark keeps no image alive", async () => {
  const [loose] = await storeTexts(["unclear-loose"]);
  await markImageUnclear({ digest: loose! });
  const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  expect(await collectImages(discardCancelledRuns, later)).toContain(loose!);
});

test("an experiment observation image is a garbage-collection root", async () => {
  const version = await trainedVersion("exp-gc");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "GC",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "E", replicates: 1 }],
  });
  const units = await unitsOf(experiment.id);
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, observation.id, units, {
    "E-1": "gc-e1",
  });
  const kept = await imageDigest("gc-e1");
  const [loose] = await storeTexts(["gc-loose"]);
  const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const collected = await collectImages(discardCancelledRuns, later);

  expect(collected).toContain(loose!);
  expect(collected).not.toContain(kept);
  expect(await blobExists(imageBlobKey(kept))).toBeTrue();
});

test("a directly uploaded sample roots its image until removed from the model corpus", async () => {
  const [digest] = await storeTexts(["gc-corpus-only"]);
  const model = "seed-detector";
  await addModelSamples({
    model,
    images: [{ digest: digest!, filename: "gc.jpg" }],
  });
  const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
  expect(await collectImages(discardCancelledRuns, later)).not.toContain(
    digest,
  );
  await removeModelSamples({ model, digests: [digest!] });
  expect(await collectImages(discardCancelledRuns, later)).toContain(digest!);
});

test("a photograph some run trained on stays, and the dish it shows is known of the others too", async () => {
  const { digests, images: placed } = await observeImages("trained and gone", [
    "gc-trained",
    "gc-untrained",
  ]);
  const [trained, untrained] = digests as [string, string];
  const { id: model } = await createModel({
    id: "gc-offline",
    name: "Trained offline",
    classes: ["seed"],
  });
  await transaction((db) =>
    importTrainingRecord(
      {
        model,
        epochs: [],
        target: {
          kind: "record",
          runId: "gc-offline-run",
          inputs: {
            recipe,
            corpus: {
              description: "Offline training",
              fingerprint: null,
              snapshotId: null,
              trainDigests: [trained],
            },
          },
        },
      },
      db,
    ),
  );
  for (const ref of placed) await unassignObservationImage(ref);
  const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
  const collected = await collectImages(discardCancelledRuns, later);
  expect(collected).toContain(untrained);
  expect(collected).not.toContain(trained);
  const shown = await (
    await database()
  )
    .select({ digest: imageDishes.imageId })
    .from(imageDishes)
    .where(inArray(imageDishes.imageId, [trained, untrained]));
  expect(shown.map(({ digest }) => digest).sort()).toEqual(
    [trained, untrained].sort(),
  );
});

test("a running annotation pins the image and cancels its previews before collection", async () => {
  const [digest] = await storeTexts(["gc-cancelled"]);
  const ref = { modelId: "seed-detector", digest: digest! };
  const run = await createAnnotationRun({ ref, input: null, scope: null });
  const { taskId } = await nextAnnotationTask(ref);
  await savePreview(taskId, { instances: [] });
  const previews = async () =>
    (await database()).$count(
      annotationPreviews,
      eq(annotationPreviews.runId, run.id),
    );
  expect(await previews()).toBe(1);
  const later = new Date(Date.now() + 25 * 3600000);
  expect(await collectImages(discardCancelledRuns, later)).not.toContain(
    digest,
  );
  await cancelAnnotationRun(ref);
  expect(await previews()).toBe(0);
  expect(await collectImages(discardCancelledRuns, later)).toContain(digest);
});
