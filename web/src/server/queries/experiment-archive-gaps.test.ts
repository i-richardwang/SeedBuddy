import { expect, test } from "bun:test";

import { storeAnnotation } from "../annotations/public";
import { archiveExperiment } from "../experiments/lifecycle";
import { createObservation } from "../experiments/observations";
import { recordManualReadings } from "../experiments/public";
import { createModel } from "../models/registry";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observedTwice,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import {
  seedDetectionResult,
  seedInferenceTaskFailure,
} from "../testing/inference";
import { ultralyticsWorker } from "../testing/workers";
import { experimentArchiveGaps } from "./experiment-archive-gaps";

test("archive gaps count the photographs waiting for a detection and those that failed", async () => {
  const { experiment, version } = await observedTwice("Archive gaps");
  const gaps = () => experimentArchiveGaps(experiment.id);
  const [failed, waiting] = [
    await imageDigest("Archive gaps-a2"),
    await imageDigest("Archive gaps-b1"),
  ];
  expect(await gaps()).toEqual({ waiting: 2, failed: 0, unread: 0 });
  await seedInferenceTaskFailure(
    { versionId: version.id, digest: failed },
    "unreadable",
  );
  expect(await gaps()).toEqual({ waiting: 1, failed: 1, unread: 0 });
  await seedDetectionResult(
    { versionId: version.id, digest: waiting },
    countedImageResult(version, waiting, 1),
    ultralyticsWorker,
  );
  await storeAnnotation(
    { modelId: experiment.modelId, digest: failed },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(await gaps()).toEqual({ waiting: 0, failed: 0, unread: 0 });
  await archiveExperiment({ experiment: experiment.id });
  expect(await gaps()).toEqual({ waiting: 0, failed: 0, unread: 0 });
  expect(await experimentArchiveGaps(crypto.randomUUID())).toBeNull();
});

test("without a trained version a photograph is unread until someone counts or confirms it", async () => {
  const model = await createModel({
    id: "archive-gaps-untrained",
    name: "Rooting",
    classes: ["rooted"],
  });
  const experiment = await createExperiment({
    model: model.id,
    name: "Untrained gaps",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const { id: observation } = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment.id, observation, units, {
    "A-1": "gaps-counted",
    "A-2": "gaps-confirmed",
  });
  const gaps = () => experimentArchiveGaps(experiment.id);
  expect(await gaps()).toEqual({ waiting: 0, failed: 0, unread: 2 });
  await recordManualReadings({
    experiment: experiment.id,
    observation,
    readings: [{ unit: units.get("A-1")!, tally: { rooted: 3 } }],
  });
  expect(await gaps()).toEqual({ waiting: 0, failed: 0, unread: 1 });
  await storeAnnotation(
    { modelId: model.id, digest: await imageDigest("gaps-confirmed") },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(await gaps()).toEqual({ waiting: 0, failed: 0, unread: 0 });
});
