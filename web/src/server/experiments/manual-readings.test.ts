import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";

import { observationCells } from "../../domain/experiments/cell-reading";
import {
  ExperimentModelConflictError,
  ManualReadingConflictError,
  ObservationConflictError,
  ObservationNotFoundError,
  UnitConflictError,
  UnitNotFoundError,
} from "../../domain/experiments/errors";
import type { Measurement } from "../../domain/experiments/measurement";
import {
  fixedCount,
  measuredDay,
  sameDay,
  unitReading,
} from "../../domain/experiments/testing";
import { ClassInvalidError } from "../../domain/models/errors";
import { createModel } from "../models/registry";
import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitSeries,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";
import { recordCultureEvents } from "./culture-events";
import { deleteUnit, setUnitBaselines, updateExperiment } from "./design";
import { recordManualReadings } from "./manual-readings";
import { createObservation, deleteObservation } from "./observations";

test("a unit counted by hand has a number with no photograph, and the count outranks the photograph's", async () => {
  const version = await trainedVersion("exp-manual-counts");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Transplanting counts",
    inoculatedOn: INOCULATED,
    measurement: measuredDay(),
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day0 = await createObservation({
    experiment: experiment.id,
    observedOn: INOCULATED,
    note: "",
  });
  const day14 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-15",
    note: "",
  });
  await assignImages(experiment.id, day0.id, units, { "A-1": "m-a1" });
  const a1 = await imageDigest("m-a1");
  await seedDetectionResult(
    { versionId: version.id, digest: a1 },
    countedImageResult(version, a1, 3),
    worker,
  );

  const readings = await recordManualReadings({
    experiment: experiment.id,
    observation: day14.id,
    readings: [
      { unit: units.get("A-1")!, tally: { germinated: 17 } },
      { unit: units.get("A-2")!, tally: { germinated: 12 } },
    ],
  });
  expect(readings.map((item) => [item.unit, item.tally]).sort()).toEqual(
    [
      [units.get("A-1")!, { germinated: 17 }],
      [units.get("A-2")!, { germinated: 12 }],
    ].sort(),
  );

  const records = (await experimentRecordsDetail(experiment.id))!;
  expect(
    records.observations.map((item) => [item.observedOn, item.hasRecords]),
  ).toEqual([
    [INOCULATED, true],
    ["2026-08-15", true],
  ]);
  const cells = observationCells(records.images, records.manualReadings);
  expect(unitReading(cells, units.get("A-1")!, day14)).toEqual({
    count: 17,
    source: "manual",
  });
  expect(unitReading(cells, units.get("A-2")!, day14)).toEqual({
    count: 12,
    source: "manual",
  });
  const sown = measuredDay(["ungerminated", "germinated"]);
  expect(unitReading(cells, units.get("A-1")!, day0, sown)).toEqual({
    count: 3,
    source: "detection",
  });

  await recordManualReadings({
    experiment: experiment.id,
    observation: day0.id,
    readings: [
      {
        unit: units.get("A-1")!,
        tally: { ungerminated: 4, germinated: 0 },
      },
    ],
  });
  const recounted = (await experimentRecordsDetail(experiment.id))!;
  expect(
    unitReading(
      observationCells(recounted.images, recounted.manualReadings),
      units.get("A-1")!,
      day0,
      sown,
    ),
  ).toEqual({ count: 4, source: "manual" });
  expect(recounted.images).toHaveLength(1);

  const series = (await unitSeries(
    { experiment: experiment.id, unit: units.get("A-2")! },
    { observation: day14.id },
  ))!;
  expect(
    series.observations.map((item) => [item.image, item.manual?.tally]),
  ).toEqual([
    [null, undefined],
    [null, { germinated: 12 }],
  ]);
  expect(series.shown).toBeNull();

  await recordManualReadings({
    experiment: experiment.id,
    observation: day14.id,
    readings: [
      { unit: units.get("A-1")!, tally: { germinated: 18 } },
      { unit: units.get("A-2")!, tally: null },
    ],
  });
  const corrected = (await experimentRecordsDetail(experiment.id))!;
  expect(
    corrected.manualReadings
      .filter((item) => item.observation === day14.id)
      .map((item) => [item.unit, item.tally]),
  ).toEqual([[units.get("A-1")!, { germinated: 18 }]]);
});

test("a count answers what its experiment measures, in the model's classes", async () => {
  const version = await trainedVersion("exp-manual-classes");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Manual classes",
    inoculatedOn: INOCULATED,
  });
  const units = await unitsOf(experiment.id);
  const day0 = await createObservation({
    experiment: experiment.id,
    observedOn: INOCULATED,
    note: "",
  });
  const unit = units.get("A-1")!;
  await expect(
    recordManualReadings({
      experiment: experiment.id,
      observation: day0.id,
      readings: [{ unit, tally: { ungerminated: 4, shoots: 1 } }],
    }),
  ).rejects.toThrow(ClassInvalidError);
  await expect(
    recordManualReadings({
      experiment: experiment.id,
      observation: day0.id,
      readings: [{ unit, tally: { germinated: 4 } }],
    }),
  ).rejects.toThrow(ManualReadingConflictError);
  await expect(
    recordManualReadings({
      experiment: experiment.id,
      observation: day0.id,
      readings: [
        { unit: randomUUID(), tally: { ungerminated: 4, germinated: 0 } },
      ],
    }),
  ).rejects.toThrow(UnitNotFoundError);
  await expect(
    recordManualReadings({
      experiment: experiment.id,
      observation: randomUUID(),
      readings: [{ unit, tally: { ungerminated: 4, germinated: 0 } }],
    }),
  ).rejects.toThrow(ObservationNotFoundError);
  expect(
    (await experimentRecordsDetail(experiment.id))!.manualReadings,
  ).toEqual([]);
});

test("a count is refused only where it lacks a class the day needs", async () => {
  const version = await trainedVersion("exp-manual-required");
  const visible = ["ungerminated", "germinated"];
  const everything = { ungerminated: 6, germinated: 4 };
  const germinated = { germinated: 4 };
  const scenario = async (name: string, measurement: Measurement) => {
    const experiment = await createExperiment({
      model: version.modelId,
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "A", replicates: 2 }],
      measurement,
    });
    const units = await unitsOf(experiment.id);
    const observe = (observedOn: string) =>
      createObservation({ experiment: experiment.id, observedOn, note: "" });
    const [first, later] = [
      await observe(INOCULATED),
      await observe("2026-08-08"),
    ];
    const enter = (day: { id: string }, tally: Record<string, number>) =>
      recordManualReadings({
        experiment: experiment.id,
        observation: day.id,
        readings: [{ unit: units.get("A-1")!, tally }],
      });
    return { experiment, units, first, later, enter };
  };

  const measured = await scenario(
    "Required on a measured day",
    measuredDay(["germinated"], visible),
  );
  await expect(measured.enter(measured.first, germinated)).rejects.toThrow(
    ManualReadingConflictError,
  );
  await measured.enter(measured.first, everything);
  await measured.enter(measured.later, germinated);
  // Another unit taking its baseline from the later day makes that a baseline day too.
  await setUnitBaselines({
    experiment: measured.experiment.id,
    units: [measured.units.get("A-2")!],
    observation: measured.later.id,
  });
  await expect(measured.enter(measured.later, germinated)).rejects.toThrow(
    ManualReadingConflictError,
  );

  const fixed = await scenario("Required over a fixed count", fixedCount(50));
  await fixed.enter(fixed.first, germinated);
  await fixed.enter(fixed.later, germinated);

  const proportion = await scenario(
    "Required on the same day",
    sameDay(["germinated"], visible),
  );
  for (const day of [proportion.first, proportion.later]) {
    await expect(proportion.enter(day, germinated)).rejects.toThrow(
      ManualReadingConflictError,
    );
    await proportion.enter(day, everything);
  }
});

test("a count is a record: it keeps its observation and unit, and holds a unit on the bench", async () => {
  const version = await trainedVersion("exp-manual-records");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Manual records",
    inoculatedOn: INOCULATED,
    measurement: measuredDay(),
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
  const unit = units.get("A-1")!;
  await recordManualReadings({
    experiment: experiment.id,
    observation: day14.id,
    readings: [{ unit, tally: { ungerminated: 2, germinated: 9 } }],
  });

  await expect(
    deleteObservation({ experiment: experiment.id, observation: day14.id }),
  ).rejects.toThrow(ObservationConflictError);
  await expect(deleteUnit({ experiment: experiment.id, unit })).rejects.toThrow(
    UnitConflictError,
  );
  await expect(
    recordCultureEvents({
      experiment: experiment.id,
      units: [unit],
      type: "discarded",
      observation: day7.id,
    }),
  ).rejects.toThrow(UnitConflictError);

  await recordCultureEvents({
    experiment: experiment.id,
    units: [units.get("A-2")!],
    type: "discarded",
    observation: day7.id,
  });
  await expect(
    recordManualReadings({
      experiment: experiment.id,
      observation: day14.id,
      readings: [
        {
          unit: units.get("A-2")!,
          tally: { ungerminated: 0, germinated: 1 },
        },
      ],
    }),
  ).rejects.toThrow(ManualReadingConflictError);

  await recordManualReadings({
    experiment: experiment.id,
    observation: day14.id,
    readings: [{ unit, tally: null }],
  });
  await deleteObservation({
    experiment: experiment.id,
    observation: day14.id,
  });
  await deleteUnit({ experiment: experiment.id, unit });
});

test("a new model cannot reinterpret existing manual counts", async () => {
  const version = await trainedVersion("manual-model-identity");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Manual model identity",
    inoculatedOn: INOCULATED,
    measurement: measuredDay(),
  });
  const unit = (await unitsOf(experiment.id)).get("A-1")!;
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: INOCULATED,
    note: "",
  });
  const other = await createModel({
    id: "other-manual-model",
    name: "Other meaning",
    classes: ["ungerminated", "germinated"],
  });
  await recordManualReadings({
    experiment: experiment.id,
    observation: observation.id,
    readings: [{ unit, tally: { ungerminated: 4, germinated: 1 } }],
  });
  const update = {
    name: experiment.name,
    plantMaterial: experiment.plantMaterial,
    explantType: experiment.explantType,
    notes: experiment.notes,
    baseMedium: experiment.baseMedium,
    inoculatedOn: experiment.inoculatedOn,
    countsUnclear: experiment.countsUnclear,
    measurement: measuredDay(),
    experiment: experiment.id,
    model: other.id,
  };
  await expect(updateExperiment(update)).rejects.toThrow(
    ExperimentModelConflictError,
  );
  const records = (await experimentRecordsDetail(experiment.id))!;
  expect(records.experiment.modelId).toBe(version.modelId);
  expect(records.manualReadings[0]!.tally).toEqual({
    ungerminated: 4,
    germinated: 1,
  });
  // The same counts can still be measured another way, since their classes mean what they did.
  const remeasured = await updateExperiment({
    ...update,
    model: undefined,
    measurement: measuredDay(["germinated"], ["germinated"]),
  });
  expect(remeasured.measurement.numeratorClasses).toEqual(["germinated"]);
  await recordManualReadings({
    experiment: experiment.id,
    observation: observation.id,
    readings: [{ unit, tally: null }],
  });
  await expect(updateExperiment(update)).rejects.toThrow(
    ExperimentModelConflictError,
  );
  await deleteObservation({
    experiment: experiment.id,
    observation: observation.id,
  });
  expect((await updateExperiment(update)).modelId).toBe(other.id);
});
