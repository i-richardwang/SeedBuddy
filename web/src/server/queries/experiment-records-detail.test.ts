import { expect, test } from "bun:test";

import {
  cellReadingFromImage,
  imageReview,
} from "../../domain/experiments/cell-reading";
import {
  appendChanges,
  createChangeset,
  decideImageSuggestions,
  submitChangeset,
} from "../annotations/public";
import { assignObservationImages } from "../experiments/observation-images";
import { createObservation } from "../experiments/observations";
import { database } from "../infra/db/client";
import { setCurrentVersion } from "../models/public";
import { readReadings } from "../readings/public";
import { createExperiment, INOCULATED, unitsOf } from "../testing/experiments";
import {
  countedImageResult,
  countedResult,
  storeTexts,
} from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import {
  registerTrainedVersion,
  singleClassVersion,
  trainedVersion,
} from "../testing/models";
import { TEST_RUNTIME, ultralyticsWorker as worker } from "../testing/workers";
import { experimentRecordsDetail } from "./experiment-records-detail";

test("two experiments analyzing one image with one version share one inference", async () => {
  const version = await trainedVersion("exp-shared");
  const [digest] = await storeTexts(["shared-image"]);
  const experimentIds: string[] = [];
  for (const name of ["Shared demand A", "Shared demand B"]) {
    const experiment = await createExperiment({
      model: version.modelId,
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "S", replicates: 1 }],
    });
    const units = await unitsOf(experiment.id);
    const observation = await createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-08",
      note: "",
    });
    await assignObservationImages({
      experiment: experiment.id,
      observation: observation.id,
      images: [
        {
          unit: units.get("S-1")!,
          digest: digest!,
          filename: "S1.jpg",
        },
      ],
    });
    experimentIds.push(experiment.id);
  }

  const states = async () =>
    Promise.all(
      experimentIds.map(
        async (id) => (await experimentRecordsDetail(id))?.images[0]?.state,
      ),
    );
  expect(await states()).toEqual(["pending", "pending"]);

  await seedDetectionResult(
    { versionId: version.id, digest: digest! },
    countedImageResult(version, digest!, 1),
    worker,
  );
  expect(await states()).toEqual(["analyzed", "analyzed"]);
});

test("a photograph read by a version that finds fewer classes than its model names the ones left unfound", async () => {
  const baseline = await singleClassVersion("exp-unfound", "baseline-v1");
  const [digest] = await storeTexts(["unfound-image"]);
  const experiment = await createExperiment({
    model: baseline.modelId,
    name: "Unfound classes",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "U", replicates: 1 }],
  });
  const units = await unitsOf(experiment.id);
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: INOCULATED,
    note: "",
  });
  await assignObservationImages({
    experiment: experiment.id,
    observation: observation.id,
    images: [{ unit: units.get("U-1")!, digest: digest!, filename: "U1.jpg" }],
  });
  const photograph = async () =>
    (await experimentRecordsDetail(experiment.id))!.images[0]!;

  expect(await photograph()).toMatchObject({
    state: "pending",
    detectionClasses: ["ungerminated"],
  });
  await seedDetectionResult(
    { versionId: baseline.id, digest: digest! },
    await countedResult(baseline, "unfound-image", { ungerminated: 6 }),
    { runtime: TEST_RUNTIME },
  );
  expect(await photograph()).toMatchObject({
    state: "analyzed",
    detectionTally: { ungerminated: 6 },
    detectionClasses: ["ungerminated"],
  });

  const ref = { digest: digest!, modelId: baseline.modelId };
  const batch = await createChangeset(ref.modelId, "Local seed", "agent");
  const box = {
    id: "local",
    class: "ungerminated",
    bbox: { x: 3, y: 3, width: 6, height: 6 },
  };
  const ids = await appendChanges(
    batch.id,
    ref.digest,
    null,
    [{ type: "add", box }],
    "agent",
  );
  await submitChangeset(batch.id, "agent");
  const pending = await photograph();
  const over = (...classes: string[]) => ({ classes, answers: classes });
  expect(pending.hasPendingAi).toBe(true);
  expect(cellReadingFromImage(pending, over("ungerminated"))).toMatchObject({
    count: 6,
    source: "detection",
  });
  await decideImageSuggestions(ref, "reviewer", {
    scope: "bulk",
    kind: "apply",
    ids,
    expectedRevisionId: null,
  });
  expect(await readReadings(ref, await database())).toMatchObject({
    complete: false,
    annotation: { instances: [box] },
  });
  const partial = await photograph();
  expect(
    cellReadingFromImage(partial, over("dead", "ungerminated")),
  ).toBeNull();
  expect(partial.annotationTally).toBeNull();
  expect(imageReview(partial)).toBe("unreviewed");
  expect(cellReadingFromImage(partial, over("ungerminated"))).toMatchObject({
    count: 6,
    source: "detection",
  });

  const trained = await registerTrainedVersion(baseline.modelId);
  await setCurrentVersion({ model: baseline.modelId, version: trained.id });
  await seedDetectionResult(
    { versionId: trained.id, digest: digest! },
    countedImageResult(trained, digest!, 6),
    worker,
  );
  expect(await photograph()).toMatchObject({
    state: "analyzed",
    detectionClasses: trained.classes,
  });
});
