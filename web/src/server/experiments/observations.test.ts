import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";

import {
  ObservationConflictError,
  UnitConflictError,
} from "../../domain/experiments/errors";
import { measuredDay } from "../../domain/experiments/testing";
import { ModelNotFoundError } from "../../domain/models/errors";
import { database } from "../infra/db/client";
import { experimentObservations } from "../infra/db/schema";
import { setCurrentVersion } from "../models/registry";
import { listExperimentOverviews } from "../queries/list-experiment-overviews";
import {
  assignImages,
  createExperiment,
  enterCounts,
  INOCULATED,
  recordsOf,
  unitsOf,
} from "../testing/experiments";
import {
  registerTrainedVersion,
  seedVersion,
  trainedVersion,
} from "../testing/models";
import { recordCultureEvents } from "./culture-events";
import { deleteExperiment } from "./design";
import {
  archiveExperiment,
  setExperimentVersionPin,
  unarchiveExperiment,
} from "./lifecycle";
import {
  createObservation,
  deleteObservation,
  updateObservation,
} from "./observations";

test("experiment creation checks the model exists", async () => {
  await expect(
    createExperiment({
      name: "Unknown model",
      model: "nobody",
      inoculatedOn: INOCULATED,
    }),
  ).rejects.toThrow(ModelNotFoundError);
});

test("archiving pins the default atomically and unarchiving retains it", async () => {
  const first = await trainedVersion("archive-model");
  const next = await registerTrainedVersion(first.modelId, "next");
  const experiment = await createExperiment({
    model: first.modelId,
    name: "Archive lifecycle",
    inoculatedOn: INOCULATED,
  });
  const ref = { experiment: experiment.id };
  // Without records there is no result to hold to a version.
  expect((await archiveExperiment(ref)).pinnedVersionId).toBeNull();
  await unarchiveExperiment(ref);
  const day = await createObservation({
    ...ref,
    observedOn: "2026-08-08",
    note: "",
  });
  await enterCounts({
    ...ref,
    observation: day.id,
    readings: [
      {
        unit: (await unitsOf(experiment.id)).get("A-1")!,
        tally: Object.fromEntries(first.classes.map((name) => [name, 3])),
      },
    ],
  });
  const archived = await archiveExperiment(ref);
  expect(archived.pinnedVersionId).toBe(first.id);
  await expect(
    setExperimentVersionPin({ ...ref, versionId: null }),
  ).rejects.toMatchObject({ code: "experiment_archived" });
  await setCurrentVersion({ model: first.modelId, version: next.id });
  await expect(archiveExperiment(ref)).rejects.toMatchObject({
    code: "experiment_archived",
  });
  expect(await unarchiveExperiment(ref)).toMatchObject({
    archivedAt: null,
    pinnedVersionId: first.id,
  });
  await archiveExperiment(ref);
  expect(
    await unarchiveExperiment({ ...ref, followDefault: true }),
  ).toMatchObject({ archivedAt: null, pinnedVersionId: null });
  await expect(
    setExperimentVersionPin({
      ...ref,
      versionId: (await seedVersion()).id,
    }),
  ).rejects.toThrow();
  expect(
    (await setExperimentVersionPin({ ...ref, versionId: null }))
      .pinnedVersionId,
  ).toBeNull();
});

test("an observation can be scheduled before any image exists", async () => {
  const version = await trainedVersion("exp-planned-observation");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Planned observation",
    inoculatedOn: INOCULATED,
  });
  await expect(
    createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-08",
      note: "",
    }),
  ).resolves.toMatchObject({ observedOn: "2026-08-08" });
  await expect(
    createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-15",
      note: "",
    }),
  ).resolves.toMatchObject({ observedOn: "2026-08-15" });

  await deleteExperiment({ experiment: experiment.id });
  await expect(recordsOf(experiment.id)).rejects.toThrow("missing experiment");
});

test("observations are dated once and ordered by the day they happened", async () => {
  const version = await trainedVersion("exp-observations");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Series",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "A", replicates: 10 },
      { name: "B", replicates: 1 },
    ],
  });
  const units = await unitsOf(experiment.id);

  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "First look",
  });
  expect([day7.ordinal, day7.observedOn, day7.note]).toEqual([
    1,
    "2026-08-08",
    "First look",
  ]);

  const day21 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-22",
    note: "",
  });
  const day14 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await expect(
    createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-15",
      note: "",
    }),
  ).rejects.toThrow(ObservationConflictError);

  await assignImages(experiment.id, day7.id, units, {
    "A-2": "s-a2-7",
    "A-10": "s-a10-7",
    "B-1": "s-b1-7",
  });
  await assignImages(experiment.id, day14.id, units, {
    "A-2": "s-a2-14",
  });

  const records = await recordsOf(experiment.id);
  expect(
    records.observations.map(({ id, observedOn }) => [id, observedOn]),
  ).toEqual([
    [day7.id, "2026-08-08"],
    [day14.id, "2026-08-15"],
    [day21.id, "2026-08-22"],
  ]);
  expect(records.units.map((unit) => unit.code)).toEqual([
    ...Array.from({ length: 10 }, (_, index) => `A-${index + 1}`),
    "B-1",
  ]);
  expect(records.images).toHaveLength(4);

  const summary = (await listExperimentOverviews()).find(
    ({ experiment: item }) => item.id === experiment.id,
  );
  expect(summary?.units).toBe(11);
  expect(summary?.observations).toBe(3);
  expect(summary?.lastObservedOn).toBe("2026-08-22");
});

test("observations cannot precede inoculation at either boundary", async () => {
  const version = await trainedVersion("exp-dates");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Dates",
    inoculatedOn: INOCULATED,
  });
  await expect(
    createObservation({
      experiment: experiment.id,
      observedOn: "2026-07-31",
      note: "",
    }),
  ).rejects.toThrow(ObservationConflictError);
  await expect(
    (async () => {
      await (await database()).insert(experimentObservations).values({
        experimentId: experiment.id,
        id: randomUUID(),
        inoculatedOn: INOCULATED,
        observedOn: "2026-07-31",
        note: "",
        createdAt: new Date(),
      });
    })(),
  ).rejects.toThrow();
});

test("observation dates can be corrected and empty days removed", async () => {
  const version = await trainedVersion("exp-date-edits");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Observation date edits",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const day14 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment.id, day7.id, units, {
    "A-1": "date-edit-1",
    "A-2": "date-edit-2",
  });
  await expect(
    updateObservation({
      experiment: experiment.id,
      observation: day14.id,
      observedOn: "2026-08-08",
      note: "",
    }),
  ).rejects.toThrow(ObservationConflictError);
  const redatedEmpty = await updateObservation({
    experiment: experiment.id,
    observation: day14.id,
    observedOn: "2026-08-29",
    note: "Final count",
  });
  expect([redatedEmpty.observedOn, redatedEmpty.note]).toEqual([
    "2026-08-29",
    "Final count",
  ]);
  const redatedRecorded = await updateObservation({
    experiment: experiment.id,
    observation: day7.id,
    observedOn: "2026-08-09",
    note: "Images checked",
  });
  expect([redatedRecorded.observedOn, redatedRecorded.note]).toEqual([
    "2026-08-09",
    "Images checked",
  ]);
  expect((await recordsOf(experiment.id)).images).toHaveLength(2);

  await deleteObservation({
    experiment: experiment.id,
    observation: day14.id,
  });
  await expect(
    deleteObservation({ experiment: experiment.id, observation: day7.id }),
  ).rejects.toThrow(ObservationConflictError);
});

test("correcting dates cannot move records beyond a unit's removal", async () => {
  const version = await trainedVersion("date-lifetime");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Date lifetime",
    inoculatedOn: INOCULATED,
    measurement: measuredDay(),
  });
  const units = await unitsOf(experiment.id);
  const unit = units.get("A-1")!;
  const counted = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  const removed = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await enterCounts({
    experiment: experiment.id,
    observation: counted.id,
    readings: [{ unit, tally: { ungerminated: 2, germinated: 3 } }],
  });
  await recordCultureEvents({
    experiment: experiment.id,
    units: [unit],
    observation: removed.id,
    type: "discarded",
  });
  for (const [observation, observedOn] of [
    [counted, "2026-08-20"],
    [removed, "2026-08-05"],
  ] as const) {
    await expect(
      updateObservation({
        experiment: experiment.id,
        observation: observation.id,
        observedOn,
        note: "",
      }),
    ).rejects.toThrow(UnitConflictError);
    const records = await recordsOf(experiment.id);
    expect(
      records.observations.find((item) => item.id === observation.id)!
        .observedOn,
    ).toBe(observation.observedOn);
  }
  const corrected = await updateObservation({
    experiment: experiment.id,
    observation: counted.id,
    observedOn: "2026-08-09",
    note: "",
  });
  expect(corrected.observedOn).toBe("2026-08-09");
});
