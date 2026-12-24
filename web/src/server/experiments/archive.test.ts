import { expect, test } from "bun:test";

import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import { observedTwice } from "../testing/experiments";
import { createObservation } from "./observations";
import * as writes from "./public";

test("archived experiment refuses all record, design, baseline and version writes", async () => {
  const { experiment, units, first } = await observedTwice(
    "Archive write protection",
  );
  const ref = { experiment: experiment.id };
  const before = (await experimentRecordsDetail(experiment.id))!;
  const treatment = before.treatments[0]!;
  const unit = units.get("A-1")!;
  const design = { name: treatment.name, note: "other", factor: null };
  const day = { ...ref, observation: first.id };
  const image = { ...ref, observationImage: before.images[0]!.id };
  const newDay = { ...ref, note: "new", observedOn: "2026-09-01" };
  const imageAssignment = {
    unit,
    digest: before.images[0]!.digest,
    filename: "new.jpg",
    replaces: null,
    unclear: false,
  };
  const event = before.units.flatMap((row) => row.events)[0]!;
  await writes.archiveExperiment(ref);
  const actions = [
    () =>
      writes.updateExperiment({
        ...ref,
        name: "change",
        model: "other",
        explantType: "",
        inoculatedOn: experiment.inoculatedOn,
        notes: "",
        plantMaterial: "",
        baseMedium: "",
        countsUnclear: false,
        measurement: experiment.measurement,
      }),
    () => writes.deleteExperiment(ref),
    () => writes.addTreatment({ ...ref, ...design, replicates: 1 }),
    () =>
      writes.updateTreatment({ ...ref, ...design, treatment: treatment.id }),
    () => writes.deleteTreatment({ ...ref, treatment: treatment.id }),
    () =>
      writes.addReplicates({ ...ref, treatment: treatment.id, replicates: 1 }),
    () =>
      writes.updateUnit({ ...ref, unit, code: "New", treatment: treatment.id }),
    () => writes.moveUnits({ ...ref, units: [unit], treatment: treatment.id }),
    () => writes.deleteUnit({ ...ref, unit }),
    () => writes.setUnitBaselines({ ...day, units: [unit] }),
    () =>
      writes.setUnitInitialCounts({ ...ref, units: [unit], initialCount: 48 }),
    () => createObservation(newDay),
    () => writes.recordObservation({ ...newDay, images: [imageAssignment] }),
    () =>
      writes.updateObservation({
        ...day,
        observedOn: first.observedOn,
        note: "Changed",
      }),
    () => writes.deleteObservation(day),
    () => writes.assignObservationImages({ ...day, images: [imageAssignment] }),
    () => writes.unassignObservationImage(image),
    () => writes.retryObservationImageAnalysis(image),
    () =>
      writes.recordManualReadings({
        ...day,
        readings: [{ unit, tally: null, expectedRevisionId: null }],
      }),
    () =>
      writes.recordCultureEvents({ ...day, units: [unit], type: "nonviable" }),
    () => writes.deleteCultureEvent({ ...ref, event: event.id }),
    () => writes.setExperimentVersionPin({ ...ref, versionId: null }),
    () => writes.archiveExperiment(ref),
  ];
  for (const write of actions)
    await expect(write()).rejects.toMatchObject({
      code: "experiment_archived",
    });
  const after = await experimentRecordsDetail(experiment.id);
  expect(after!.observations).toEqual(before.observations);
  expect(after!.units).toEqual(before.units);
  expect(after!.manualReadings).toEqual(before.manualReadings);
});
