import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import {
  ObservationConflictError,
  UnitConflictError,
} from "../../domain/experiments/errors";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import {
  ClassInvalidError,
  ModelNotFoundError,
} from "../../domain/models/errors";
import { database } from "../infra/db/client";
import { experimentObservations } from "../infra/db/schema";
import {
  createModel,
  readModel,
  setCurrentVersion,
  setModelSettings,
} from "../models/registry";
import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import { listExperimentOverviews } from "../queries/list-experiment-overviews";
import {
  assignImages,
  createExperiment,
  INOCULATED,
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
import { recordManualReadings } from "./manual-readings";
import {
  createObservation,
  deleteObservation,
  updateObservation,
} from "./observations";

test("experiment creation checks the model exists", async () => {
  await expect(
    createExperiment({
      name: "Unknown model",
      modelId: "nobody",
      inoculatedOn: INOCULATED,
    }),
  ).rejects.toThrow(ModelNotFoundError);
});

test("an observation counts the classes its model counts by default, and keeps them when the default changes", async () => {
  const seeds = (await readModel(SEED_DETECTOR.id, await database()))!;
  expect(seeds.countedClasses).toEqual(["ungerminated", "germinated", "dead"]);

  const model = await createModel({
    id: "counted-by-default",
    name: "Counted by default",
    classes: ["seed", "germinated", "empty"],
    countedClasses: ["seed", "germinated"],
  });
  const experiment = await createExperiment({
    modelId: model.id,
    name: "Counted by default",
    inoculatedOn: INOCULATED,
  });
  const day = (observedOn: string) =>
    createObservation({
      experiment: experiment.id,
      observedOn,
      note: "",
    });
  const sown = await day("2026-08-01");
  expect(sown.countedClasses).toEqual(["seed", "germinated"]);

  await setModelSettings({
    model: model.id,
    countedClasses: model.classes,
    area: model.area,
    annotation: model.annotation,
  });
  expect((await day("2026-08-08")).countedClasses).toEqual(model.classes);
  const records = (await experimentRecordsDetail(experiment.id))!;
  expect(records.observations[0]!.countedClasses).toEqual([
    "seed",
    "germinated",
  ]);
});

test("an observation counts the classes it names, in its model's order", async () => {
  const version = await trainedVersion("exp-counted");
  const experiment = await createExperiment({
    modelId: version.modelId,
    name: "Counted",
    inoculatedOn: INOCULATED,
  });
  const sown = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-01",
    note: "",
  });
  expect(sown.countedClasses).toEqual([...SEED_DETECTOR.classes]);

  await expect(
    createObservation({
      experiment: experiment.id,
      observedOn: "2026-08-08",
      note: "",
      countedClasses: ["germinated", "shoot"],
    }),
  ).rejects.toThrow(ClassInvalidError);
  const germinated = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
    countedClasses: ["germinated"],
  });
  expect(germinated.countedClasses).toEqual(["germinated"]);

  const reordered = await updateObservation({
    experiment: experiment.id,
    observation: sown.id,
    observedOn: sown.observedOn,
    note: sown.note,
    countedClasses: ["germinated", "ungerminated"],
  });
  expect(reordered.countedClasses).toEqual(["ungerminated", "germinated"]);

  const empty = (async () => {
    await (
      await database()
    )
      .update(experimentObservations)
      .set({ countedClasses: [] })
      .where(eq(experimentObservations.id, germinated.id));
  })();
  await expect(empty).rejects.toThrow();
});

test("archiving pins the default atomically and unarchiving retains it", async () => {
  const first = await trainedVersion("archive-model");
  const next = await registerTrainedVersion(first.modelId, "next");
  const experiment = await createExperiment({
    modelId: first.modelId,
    name: "Archive lifecycle",
    inoculatedOn: INOCULATED,
  });
  const ref = { experiment: experiment.id };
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
    modelId: version.modelId,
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
  expect(await experimentRecordsDetail(experiment.id)).toBeNull();
});

test("observations are dated once and ordered by the day they happened", async () => {
  const version = await trainedVersion("exp-observations");
  const experiment = await createExperiment({
    modelId: version.modelId,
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

  const records = await experimentRecordsDetail(experiment.id);
  expect(
    records?.observations.map(({ id, observedOn }) => [id, observedOn]),
  ).toEqual([
    [day7.id, "2026-08-08"],
    [day14.id, "2026-08-15"],
    [day21.id, "2026-08-22"],
  ]);
  expect(records?.units.map((unit) => unit.code)).toEqual([
    ...Array.from({ length: 10 }, (_, index) => `A-${index + 1}`),
    "B-1",
  ]);
  expect(records?.images).toHaveLength(4);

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
    modelId: version.modelId,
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
        countedClasses: [...SEED_DETECTOR.classes],
        note: "",
        createdAt: new Date(),
      });
    })(),
  ).rejects.toThrow();
});

test("observation dates can be corrected and empty days removed", async () => {
  const version = await trainedVersion("exp-date-edits");
  const experiment = await createExperiment({
    modelId: version.modelId,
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
      countedClasses: day14.countedClasses,
    }),
  ).rejects.toThrow(ObservationConflictError);
  const redatedEmpty = await updateObservation({
    experiment: experiment.id,
    observation: day14.id,
    observedOn: "2026-08-29",
    note: "Final count",
    countedClasses: day14.countedClasses,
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
    countedClasses: day7.countedClasses,
  });
  expect([redatedRecorded.observedOn, redatedRecorded.note]).toEqual([
    "2026-08-09",
    "Images checked",
  ]);
  expect((await experimentRecordsDetail(experiment.id))?.images).toHaveLength(
    2,
  );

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
    modelId: version.modelId,
    name: "Date lifetime",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const unit = units.get("A-1")!;
  const counted = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
    countedClasses: ["ungerminated", "germinated"],
  });
  const removed = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await recordManualReadings({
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
        countedClasses: observation.countedClasses,
      }),
    ).rejects.toThrow(UnitConflictError);
    const records = (await experimentRecordsDetail(experiment.id))!;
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
    countedClasses: counted.countedClasses,
  });
  expect(corrected.observedOn).toBe("2026-08-09");
});
