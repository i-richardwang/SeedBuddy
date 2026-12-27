import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { classColor } from "../../domain/models/classes";
import { storeAnnotation } from "../annotations/documents";
import {
  appendChanges,
  createChangeset,
  submitChangeset,
} from "../annotations/public";
import {
  archiveExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
} from "../experiments/lifecycle";
import { createObservation } from "../experiments/observations";
import { database } from "../infra/db/client";
import { models } from "../infra/db/schema";
import {
  createModel,
  retireModelVersion,
  setCurrentVersion,
} from "../models/registry";
import { experimentObservationImageDetail } from "../queries/experiment-observation-image-detail";
import { experimentProgressDetail } from "../queries/experiment-progress-detail";
import { listExperimentOverviews } from "../queries/list-experiment-overviews";
import { readResult } from "../queries/read-result";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observeImagesForModel,
  recordsOf,
  unitSeries,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import {
  seedDetectionResult,
  seedInferenceTaskFailure,
} from "../testing/inference";
import { registerTrainedVersion, trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";

test("a trained version reads only once it is made current, and the one left behind returns at once", async () => {
  const first = await trainedVersion("exp-retrained");
  const experiment = await createExperiment({
    model: first.modelId,
    name: "Retrained",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day7.id, units, {
    "A-1": "retrained-d7",
  });
  const digest = await imageDigest("retrained-d7");
  const imageOf = async () =>
    (await recordsOf(experiment.id)).images.find(
      (image) => image.digest === digest,
    )!;
  const ref = {
    experiment: experiment.id,
    observationImage: (await imageOf()).id,
  };
  await seedDetectionResult(
    { versionId: first.id, digest },
    countedImageResult(first, digest, 3),
    worker,
  );
  const read = (await experimentObservationImageDetail(ref))!;
  expect(read.review.detection?.instances).toHaveLength(3);

  const next = await registerTrainedVersion("exp-retrained", "yolo-v2");
  expect((await imageOf()).state).toBe("analyzed");

  await setCurrentVersion({ model: "exp-retrained", version: next.id });
  expect((await imageOf()).state).toBe("pending");
  expect(
    (await experimentObservationImageDetail(ref))!.review.detection,
  ).toBeNull();

  await setExperimentVersionPin({
    experiment: experiment.id,
    versionId: first.id,
  });
  expect((await imageOf()).state).toBe("analyzed");
  expect(
    (await experimentObservationImageDetail(ref))!.review.detection,
  ).toEqual(read.review.detection);
  await setExperimentVersionPin({ experiment: experiment.id, versionId: null });
  expect((await imageOf()).state).toBe("pending");

  await setCurrentVersion({ model: "exp-retrained", version: first.id });
  expect((await imageOf()).state).toBe("analyzed");
  expect((await imageOf()).detectionTally).toEqual({ ungerminated: 3 });
});

test("an untrained model is observed and read by a reviewer alone", async () => {
  const model = await createModel({
    id: "exp-untrained",
    name: "Rooting",
    classes: ["rooted"],
  });
  const experiment = await createExperiment({
    model: model.id,
    name: "Untrained",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment.id, observation.id, units, {
    "A-1": "untrained-d14",
  });
  const digest = await imageDigest("untrained-d14");
  const cell = async () =>
    (await recordsOf(experiment.id)).images.find(
      (image) => image.digest === digest,
    )!;

  expect((await cell()).state).toBe("unread");
  expect((await cell()).detectionTally).toBeNull();

  const image = (await experimentObservationImageDetail({
    experiment: experiment.id,
    observationImage: (await cell()).id,
  }))!;
  expect(image.model.id).toBe(model.id);
  expect(image.review.detection).toBeNull();

  await storeAnnotation(
    { digest, modelId: model.id },
    [
      {
        id: "a",
        class: "rooted",
        bbox: { x: 2, y: 3, width: 4, height: 5 },
      },
      {
        id: "b",
        class: "rooted",
        bbox: { x: 9, y: 3, width: 4, height: 5 },
      },
    ],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect((await cell()).annotationTally).toEqual({ rooted: 2 });
});

test("archived boxes keep their colors when the model's class order changes", async () => {
  const model = await createModel({
    id: "exp-box-colors",
    name: "Box colors",
    classes: ["seed", "root"],
  });
  const { experiment, digests, images } = await observeImagesForModel(
    "Box colors",
    ["box-colors"],
    model.id,
  );
  await storeAnnotation(
    { digest: digests[0]!, modelId: model.id },
    [{ id: "a", class: "root", bbox: { x: 2, y: 3, width: 4, height: 5 } }],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  const ref = { experiment: experiment.id };
  await archiveExperiment(ref);
  const classes = ["root", "seed"];
  const db = await database();
  await db
    .update(models)
    .set({ classes, numeratorClasses: classes, denominatorClasses: classes })
    .where(eq(models.id, model.id));

  const photo = (await experimentObservationImageDetail(images[0]!))!;
  expect(photo.model).toEqual({
    id: model.id,
    name: model.name,
    classes: model.classes,
  });
  const unit = { ...ref, unit: photo.unit.id };
  const color = async () => {
    const { model, review } = (await unitSeries(unit))!.shown!;
    return classColor(model.classes, review.annotation!.instances[0]!.class);
  };
  expect(await color()).toEqual(classColor(model.classes, "root"));
  await unarchiveExperiment(ref);
  expect(await color()).toEqual(classColor(classes, "root"));
});

test("retired versions suppress failed task alerts, and archived experiments freeze progress and pending AI badges", async () => {
  const version = await trainedVersion("exp-retired-freeze");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Retired and frozen",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day.id, units, {
    "A-1": "retired-freeze-photo",
  });
  const digest = await imageDigest("retired-freeze-photo");
  const cell = async () => (await recordsOf(experiment.id)).images[0]!;
  const ref = {
    experiment: experiment.id,
    observationImage: (await cell()).id,
  };
  await setExperimentVersionPin({
    experiment: experiment.id,
    versionId: version.id,
  });
  await seedInferenceTaskFailure(
    { versionId: version.id, digest },
    "worker crashed",
  );
  expect((await cell()).state).toBe("failed");
  expect((await experimentObservationImageDetail(ref))?.failure).toEqual({
    digest,
    versionId: version.id,
    error: "worker crashed",
  });

  const runnable = await registerTrainedVersion(version.modelId, "yolo-v2");
  await setCurrentVersion({ model: version.modelId, version: runnable.id });
  await retireModelVersion({ model: version.modelId, version: version.id });
  expect((await cell()).state).toBe("unread");
  expect(await experimentObservationImageDetail(ref)).toMatchObject({
    canInfer: false,
    failure: null,
  });

  // Re-pin to the runnable version, add pending AI suggestion, then archive and verify strict freeze.
  await setExperimentVersionPin({
    experiment: experiment.id,
    versionId: runnable.id,
  });
  const batch = await createChangeset(version.modelId, "Review", "agent");
  await appendChanges(
    batch.id,
    digest,
    null,
    [
      {
        type: "add",
        box: {
          id: "b1",
          class: "ungerminated",
          bbox: { x: 1, y: 1, width: 5, height: 5 },
        },
      },
    ],
    "agent",
  );
  await submitChangeset(batch.id, "agent");
  expect((await experimentProgressDetail(experiment.id))?.waiting).toBe(1);
  expect(
    (await listExperimentOverviews()).find(
      (item) => item.experiment.id === experiment.id,
    )?.pendingAiImages,
  ).toBe(1);

  await archiveExperiment({ experiment: experiment.id });
  expect((await experimentProgressDetail(experiment.id))?.waiting).toBe(0);
  const archived = (await readResult(experiment.id, "live"))!;
  expect(archived.result.rows[0]!.cells[0]!.image).toMatchObject({
    state: "unread",
    hasPendingAi: false,
  });
  expect(
    (await listExperimentOverviews()).find(
      (item) => item.experiment.id === experiment.id,
    )?.pendingAiImages,
  ).toBe(0);
  const archivedBeforeRetire = await experimentObservationImageDetail(ref);
  expect(archivedBeforeRetire).toMatchObject({
    effectiveVersionId: runnable.id,
    canInfer: false,
  });
  const replacement = await registerTrainedVersion(version.modelId, "yolo-v3");
  await setCurrentVersion({ model: version.modelId, version: replacement.id });
  await retireModelVersion({ model: version.modelId, version: runnable.id });
  const archivedAfterRetire = await experimentObservationImageDetail(ref);
  expect(archivedAfterRetire).toEqual(archivedBeforeRetire);
});
