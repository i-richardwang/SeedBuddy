import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import {
  ExperimentMeasurementConflictError,
  ExperimentNameTakenError,
  ExperimentNotFoundError,
  ExperimentRecordsConflictError,
  ObservationConflictError,
  ObservationNotFoundError,
  TreatmentConflictError,
  TreatmentNotFoundError,
  UnitConflictError,
  UnitNameTakenError,
  UnitNotFoundError,
  UnitSelectionConflictError,
} from "../../domain/experiments/errors";
import {
  calendarDaySchema,
  formatFactor,
} from "../../domain/experiments/schema";
import {
  fixedCount,
  measuredDay,
  sameDay,
} from "../../domain/experiments/testing";
import { SEED_DETECTOR_MODEL_ID } from "../../domain/models/builtins";
import { ClassInvalidError } from "../../domain/models/errors";
import { imageBlobKey } from "../images/keys";
import { blobExists } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import { experiments, experimentUnits } from "../infra/db/schema";
import {
  createModel,
  listModelVersions,
  setModelSettings,
} from "../models/registry";
import { experimentRecordsDetail } from "../queries/experiment-records-detail";
import { experimentSummaryDetail } from "../queries/experiment-summary-detail";
import { listExperimentOverviews } from "../queries/list-experiment-overviews";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitsOf,
} from "../testing/experiments";
import { imageDigest } from "../testing/images";
import { trainedVersion } from "../testing/models";
import {
  addReplicates,
  addTreatment,
  deleteExperiment,
  deleteTreatment,
  deleteUnit,
  moveUnits,
  setUnitBaselines,
  setUnitInitialCounts,
  updateExperiment,
  updateTreatment,
  updateUnit,
} from "./design";
import { recordManualReadings } from "./manual-readings";
import { createObservation, deleteObservation } from "./observations";

test("start on a fresh deployment with the builtin seed germination model", async () => {
  expect(calendarDaySchema.safeParse("2026-02-29").success).toBeFalse();
  expect(calendarDaySchema.safeParse("2024-02-29").success).toBeTrue();
  const offered = await listModelVersions("seed-detector");
  expect(offered.every((v) => v.artifact !== null)).toBeTrue();
  const experiment = await createExperiment({
    model: SEED_DETECTOR_MODEL_ID,
    name: "Day one",
    inoculatedOn: INOCULATED,
  });
  expect(experiment.inoculatedOn).toBe(INOCULATED);
  expect(experiment.modelId).toBe(SEED_DETECTOR_MODEL_ID);
  expect(experiment.measurement).toEqual(
    measuredDay(["germinated"], ["ungerminated", "germinated", "dead"]),
  );
});

test("have server-owned identities and one name each", async () => {
  const first = await createExperiment({
    name: "  Germination A  ",
    inoculatedOn: INOCULATED,
  });
  await expect(
    createExperiment({
      name: "germination a",
      inoculatedOn: INOCULATED,
    }),
  ).rejects.toThrow(ExperimentNameTakenError);

  expect(first.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(first.name).toBe("Germination A");

  const invalidUnit = (async () => {
    const [treatment] = (await experimentRecordsDetail(first.id))!.treatments;
    await (await database()).insert(experimentUnits).values({
      experimentId: first.id,
      id: randomUUID(),
      code: " A1 ",
      treatmentId: treatment!.id,
    });
  })();
  await expect(invalidUnit).rejects.toThrow();
});

test("the design lays out units before any image exists", async () => {
  const experiment = await createExperiment({
    name: "Hormones",
    plantMaterial: "  Arabidopsis Col-0  ",
    explantType: "Seeds",
    baseMedium: "MS",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "CK", note: "Hormone-free MS", replicates: 2 },
      {
        name: " T1 ",
        factor: { name: " 6-BA ", level: "1.0", unit: " mg/L " },
        replicates: 3,
      },
    ],
  });
  expect(experiment.plantMaterial).toBe("Arabidopsis Col-0");
  expect([experiment.explantType, experiment.baseMedium]).toEqual([
    "Seeds",
    "MS",
  ]);
  expect(experiment.notes).toBe("");

  const records = (await experimentRecordsDetail(experiment.id))!;
  const [control, auxin] = records.treatments;
  expect([control?.position, auxin?.position]).toEqual([1, 2]);
  expect(control?.note).toBe("Hormone-free MS");
  expect(auxin?.name).toBe("T1");
  expect(auxin?.factor).toEqual({
    name: "6-BA",
    level: "1.0",
    unit: "mg/L",
  });
  expect(records.observations).toEqual([]);
  expect(records.units.map((unit) => [unit.code, unit.treatment])).toEqual([
    ["CK-1", control?.id],
    ["CK-2", control?.id],
    ["T1-1", auxin?.id],
    ["T1-2", auxin?.id],
    ["T1-3", auxin?.id],
  ]);
  expect(records.units.every((unit) => unit.events.length === 0)).toBeTrue();

  const summary = (await listExperimentOverviews()).find(
    ({ experiment: item }) => item.id === experiment.id,
  );
  expect(summary?.treatments).toBe(2);
  expect(summary?.units).toBe(5);
  expect(summary?.observations).toBe(0);
  expect(summary?.lastObservedOn).toBeNull();
});

test("a treatment can gain replicates after it is designed", async () => {
  const experiment = await createExperiment({
    name: "More units",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "T1", replicates: 1 }],
  });
  const [treatment] = (await experimentRecordsDetail(experiment.id))!
    .treatments;
  const added = await addReplicates({
    experiment: experiment.id,
    treatment: treatment!.id,
    replicates: 2,
  });
  expect(added.map((unit) => unit.code)).toEqual(["T1-2", "T1-3"]);
  await expect(
    addReplicates({
      experiment: experiment.id,
      treatment: randomUUID(),
      replicates: 1,
    }),
  ).rejects.toThrow(TreatmentNotFoundError);
  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.units.map((unit) => unit.code)).toEqual([
    "T1-1",
    "T1-2",
    "T1-3",
  ]);
});

test("treatment names and unit codes are unique", async () => {
  const experiment = await createExperiment({
    name: "Unique",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "CK", replicates: 2 },
      { name: "T1", replicates: 1 },
    ],
  });
  const [control, treated] = (await experimentRecordsDetail(experiment.id))!
    .treatments;

  await expect(
    addTreatment({
      experiment: experiment.id,
      name: "ck",
      factor: null,
      note: "",
      replicates: 1,
    }),
  ).rejects.toMatchObject({
    code: "treatment_name_taken",
    category: "conflict",
  });
  await expect(
    updateTreatment({
      experiment: experiment.id,
      treatment: treated!.id,
      name: "CK",
      factor: null,
      note: "",
    }),
  ).rejects.toMatchObject({
    code: "treatment_name_taken",
    category: "conflict",
  });

  const units = await unitsOf(experiment.id);
  await expect(
    updateUnit({
      experiment: experiment.id,
      unit: units.get("T1-1")!,
      code: "ck-1",
      treatment: treated!.id,
    }),
  ).rejects.toThrow(UnitNameTakenError);
  await expect(
    updateUnit({
      experiment: experiment.id,
      unit: units.get("T1-1")!,
      code: "T1-1",
      treatment: randomUUID(),
    }),
  ).rejects.toThrow(TreatmentNotFoundError);
  await expect(
    updateUnit({
      experiment: experiment.id,
      unit: randomUUID(),
      code: "X-1",
      treatment: treated!.id,
    }),
  ).rejects.toThrow(UnitNotFoundError);

  const moved = await updateUnit({
    experiment: experiment.id,
    unit: units.get("CK-1")!,
    code: "CK-1",
    treatment: treated!.id,
  });
  expect(moved.treatment).toBe(treated!.id);

  await deleteTreatment({
    experiment: experiment.id,
    treatment: control!.id,
  });
  const after = await experimentRecordsDetail(experiment.id);
  expect(after?.treatments).toEqual([{ ...treated!, position: 1 }]);
  expect(after?.units.map((unit) => [unit.code, unit.treatment])).toEqual([
    ["CK-1", treated!.id],
    ["T1-1", treated!.id],
  ]);
});

test("an experiment keeps a treatment, and a treatment keeps a replicate", async () => {
  const experiment = await createExperiment({
    name: "Floor",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "CK", replicates: 1 },
      { name: "T1", replicates: 2 },
    ],
  });
  const [control, treated] = (await experimentRecordsDetail(experiment.id))!
    .treatments;
  const units = await unitsOf(experiment.id);

  await expect(
    deleteUnit({ experiment: experiment.id, unit: units.get("CK-1")! }),
  ).rejects.toThrow(UnitConflictError);
  await expect(
    updateUnit({
      experiment: experiment.id,
      unit: units.get("CK-1")!,
      code: "CK-1",
      treatment: treated!.id,
    }),
  ).rejects.toThrow(UnitConflictError);
  await deleteUnit({ experiment: experiment.id, unit: units.get("T1-2")! });

  await deleteTreatment({
    experiment: experiment.id,
    treatment: control!.id,
  });
  await expect(
    deleteTreatment({ experiment: experiment.id, treatment: treated!.id }),
  ).rejects.toThrow(TreatmentConflictError);
  expect(
    (await experimentRecordsDetail(experiment.id))?.units.map(
      (unit) => unit.code,
    ),
  ).toEqual(["T1-1"]);
});

test("several units can move to another treatment together", async () => {
  const experiment = await createExperiment({
    name: "Move units",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "CK", replicates: 3 },
      { name: "T1", replicates: 1 },
    ],
  });
  const [control, treated] = (await experimentRecordsDetail(experiment.id))!
    .treatments;
  const units = await unitsOf(experiment.id);

  await expect(
    moveUnits({
      experiment: experiment.id,
      units: [units.get("CK-1")!, units.get("CK-2")!, units.get("CK-3")!],
      treatment: treated!.id,
    }),
  ).rejects.toThrow(UnitConflictError);
  expect(
    (await experimentRecordsDetail(experiment.id))?.units.filter(
      (unit) => unit.treatment === control!.id,
    ),
  ).toHaveLength(3);

  const moved = await moveUnits({
    experiment: experiment.id,
    units: [units.get("CK-1")!, units.get("CK-2")!],
    treatment: treated!.id,
  });
  expect(moved.map((unit) => unit.treatment)).toEqual([
    treated!.id,
    treated!.id,
  ]);
  expect(
    (await experimentRecordsDetail(experiment.id))?.units.filter(
      (unit) => unit.treatment === control!.id,
    ),
  ).toHaveLength(1);
});

test("a treatment leaves with its units unless they have records", async () => {
  const version = await trainedVersion("exp-delete-treatment");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Delete treatment",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "CK", replicates: 2 },
      { name: "T1", replicates: 1 },
    ],
  });
  const [control, treated] = (await experimentRecordsDetail(experiment.id))!
    .treatments;
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(
    experiment.id,
    observation.id,
    await unitsOf(experiment.id),
    {
      "T1-1": "t1-1",
    },
  );

  await expect(
    deleteTreatment({ experiment: experiment.id, treatment: treated!.id }),
  ).rejects.toThrow(TreatmentConflictError);
  await deleteTreatment({
    experiment: experiment.id,
    treatment: control!.id,
  });
  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.treatments.map((treatment) => treatment.name)).toEqual([
    "T1",
  ]);
  expect(records?.units.map((unit) => unit.code)).toEqual(["T1-1"]);
  expect(records?.images).toHaveLength(1);
});

test("a unit keeps its images when its code is corrected", async () => {
  const version = await trainedVersion("exp-rename");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Typo",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const observation = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, observation.id, units, {
    "A-1": "r-a1",
  });

  const [treatment] = (await experimentRecordsDetail(experiment.id))!
    .treatments;
  const renamed = await updateUnit({
    experiment: experiment.id,
    unit: units.get("A-1")!,
    code: "A-01",
    treatment: treatment!.id,
  });
  expect(renamed.code).toBe("A-01");
  await expect(
    updateUnit({
      experiment: experiment.id,
      unit: units.get("A-2")!,
      code: "A-01",
      treatment: treatment!.id,
    }),
  ).rejects.toThrow(UnitNameTakenError);

  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.units.map((unit) => unit.code)).toEqual(["A-01", "A-2"]);
  expect(records?.images).toHaveLength(1);
  expect(records?.images[0]?.unit).toBe(units.get("A-1")!);
});

test("the notebook stays editable after an observation is added", async () => {
  const version = await trainedVersion("exp-notebook");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Notebook",
    plantMaterial: "Arabidopsis",
    explantType: "Leaf discs",
    baseMedium: "MS",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });

  const added = await addTreatment({
    experiment: experiment.id,
    name: "T1",
    factor: null,
    note: "",
    replicates: 1,
  });
  expect(added.name).toBe("T1");
  const protocol = await updateExperiment({
    experiment: experiment.id,
    name: experiment.name,
    plantMaterial: experiment.plantMaterial,
    explantType: experiment.explantType,
    baseMedium: "B5",
    notes: experiment.notes,
    inoculatedOn: experiment.inoculatedOn,
    countsUnclear: experiment.countsUnclear,
    measurement: experiment.measurement,
  });
  expect(protocol.baseMedium).toBe("B5");
  await expect(
    updateExperiment({
      experiment: experiment.id,
      name: experiment.name,
      plantMaterial: experiment.plantMaterial,
      explantType: experiment.explantType,
      baseMedium: "B5",
      notes: experiment.notes,
      inoculatedOn: "2026-08-09",
      countsUnclear: experiment.countsUnclear,
      measurement: experiment.measurement,
    }),
  ).rejects.toThrow(ObservationConflictError);

  const annotated = await updateExperiment({
    experiment: experiment.id,
    name: "Notebook, first run",
    plantMaterial: experiment.plantMaterial,
    explantType: experiment.explantType,
    baseMedium: "B5",
    notes: "Protocol note corrected",
    inoculatedOn: experiment.inoculatedOn,
    countsUnclear: true,
    measurement: experiment.measurement,
  });
  expect([annotated.name, annotated.notes, annotated.countsUnclear]).toEqual([
    "Notebook, first run",
    "Protocol note corrected",
    true,
  ]);

  const treatment = (await experimentRecordsDetail(experiment.id))!
    .treatments[0]!;
  const described = await updateTreatment({
    experiment: experiment.id,
    treatment: treatment.id,
    name: treatment.name,
    factor: { name: "6-BA", level: "1.0", unit: "mg/L" },
    note: "Recorded from the notebook afterwards",
  });
  expect(formatFactor(described.factor)).toBe("6-BA 1.0 mg/L");
  const renamed = await updateUnit({
    experiment: experiment.id,
    unit: units.get("A-1")!,
    code: "A-1a",
    treatment: added.id,
  });
  expect([renamed.code, renamed.treatment]).toEqual(["A-1a", added.id]);
  await deleteUnit({
    experiment: experiment.id,
    unit: units.get("A-1")!,
  });
  expect(
    (await experimentRecordsDetail(experiment.id))?.units.map(
      (unit) => unit.code,
    ),
  ).toEqual(["A-2", "T1-1"]);
});

test("images keep their units, and experiments without them can be deleted", async () => {
  const version = await trainedVersion("exp-maint");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Draft",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const revised = await updateExperiment({
    experiment: experiment.id,
    name: "Final",
    plantMaterial: "Tobacco BY-2",
    explantType: "Leaf discs",
    baseMedium: "MS + 3% sucrose",
    notes: "Draft protocol",
    inoculatedOn: "2026-08-02",
    countsUnclear: false,
    measurement: experiment.measurement,
  });
  expect([revised.name, revised.inoculatedOn]).toEqual(["Final", "2026-08-02"]);

  const day7 = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day7.id, units, {
    "A-1": "m-a1-1",
    "A-2": "m-a2-1",
  });
  await expect(
    deleteUnit({
      experiment: experiment.id,
      unit: units.get("A-2")!,
    }),
  ).rejects.toThrow(UnitConflictError);
  const records = await experimentRecordsDetail(experiment.id);
  expect(records?.observations.map((item) => item.id)).toEqual([day7.id]);
  expect(records?.units.map((unit) => unit.code)).toEqual(["A-1", "A-2"]);
  expect(records?.images).toHaveLength(2);
  const first = await imageDigest("m-a1-1");
  expect(await blobExists(imageBlobKey(first))).toBeTrue();

  await expect(deleteExperiment({ experiment: experiment.id })).rejects.toThrow(
    ExperimentRecordsConflictError,
  );

  const disposable = await createExperiment({
    name: "Disposable draft",
    inoculatedOn: INOCULATED,
  });
  await deleteExperiment({ experiment: disposable.id });
  expect(await experimentRecordsDetail(disposable.id)).toBeNull();
  await expect(deleteExperiment({ experiment: disposable.id })).rejects.toThrow(
    ExperimentNotFoundError,
  );
  expect(await blobExists(imageBlobKey(first))).toBeTrue();
});

test("a unit takes its rates against the observation it names, until it names none", async () => {
  const version = await trainedVersion("exp-unit-baseline");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Named baseline",
    inoculatedOn: INOCULATED,
    measurement: measuredDay(),
    treatments: [{ name: "A", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const [a1, a2] = [units.get("A-1")!, units.get("A-2")!];
  const observe = (observedOn: string) =>
    createObservation({ experiment: experiment.id, observedOn, note: "" });
  const sown = await observe(INOCULATED);
  const grown = await observe("2026-08-08");
  const spare = await observe("2026-08-15");
  await recordManualReadings({
    experiment: experiment.id,
    observation: sown.id,
    readings: [{ unit: a1, tally: { ungerminated: 20, germinated: 0 } }],
  });
  await recordManualReadings({
    experiment: experiment.id,
    observation: grown.id,
    readings: [
      { unit: a1, tally: { germinated: 10 } },
      { unit: a2, tally: { ungerminated: 6, germinated: 4 } },
    ],
  });
  const baselines = async () => {
    const records = (await experimentRecordsDetail(experiment.id))!;
    return new Map(records.units.map((unit) => [unit.code, unit.baseline]));
  };
  const rate = async () =>
    (await experimentSummaryDetail(experiment.id))!.cells.find(
      (cell) => cell.observation === grown.id,
    )!.rate;

  expect(await rate()).toMatchObject({ n: 1, mean: 0.5 });
  expect(
    await setUnitBaselines({
      experiment: experiment.id,
      units: [a2],
      observation: grown.id,
    }),
  ).toEqual({ units: 1 });
  expect(await baselines()).toEqual(
    new Map([
      ["A-1", null],
      ["A-2", grown.id],
    ]),
  );
  expect(await rate()).toMatchObject({ n: 1, mean: 0.5 });

  await expect(
    setUnitBaselines({
      experiment: experiment.id,
      units: { treatment: null, expected: 3 },
      observation: spare.id,
    }),
  ).rejects.toThrow(UnitSelectionConflictError);
  await expect(
    setUnitBaselines({
      experiment: experiment.id,
      units: [a2],
      observation: randomUUID(),
    }),
  ).rejects.toThrow(ObservationNotFoundError);
  await setUnitBaselines({
    experiment: experiment.id,
    units: { treatment: null, expected: 2 },
    observation: spare.id,
  });
  expect(await rate()).toBeNull();

  await deleteObservation({ experiment: experiment.id, observation: spare.id });
  expect(await baselines()).toEqual(
    new Map([
      ["A-1", null],
      ["A-2", null],
    ]),
  );
  expect(await rate()).toMatchObject({ n: 1, mean: 0.5 });

  await setUnitBaselines({
    experiment: experiment.id,
    units: [a2],
    observation: grown.id,
  });
  await setUnitBaselines({
    experiment: experiment.id,
    units: [a2],
    observation: null,
  });
  expect((await baselines()).get("A-2")).toBeNull();
});

test("an experiment measures what its model suggests, and keeps it when the suggestion changes", async () => {
  const model = await createModel({
    id: "suggested-measurement",
    name: "Suggested measurement",
    classes: ["seed", "germinated", "empty"],
    numeratorClasses: ["germinated"],
    denominatorClasses: ["germinated", "seed"],
  });
  const experiment = await createExperiment({
    model: model.id,
    name: "Suggested measurement",
    inoculatedOn: INOCULATED,
  });
  const suggested = measuredDay(["germinated"], ["seed", "germinated"]);
  expect(experiment.measurement).toEqual(suggested);
  await setModelSettings({
    model: model.id,
    numeratorClasses: ["seed"],
    denominatorClasses: ["seed"],
    area: model.area,
    annotation: model.annotation,
  });
  expect(
    (await experimentRecordsDetail(experiment.id))!.experiment.measurement,
  ).toEqual(suggested);
});

test("an experiment changes how it measures at any time, in its model's classes", async () => {
  const experiment = await createExperiment({
    name: "Changed measurement",
    inoculatedOn: INOCULATED,
    measurement: fixedCount(50),
  });
  expect(experiment.measurement).toEqual(fixedCount(50));
  await createObservation({
    experiment: experiment.id,
    observedOn: INOCULATED,
    note: "",
  });
  const { id, name, plantMaterial, explantType, baseMedium, notes } =
    experiment;
  const measure = (measurement: typeof experiment.measurement) =>
    updateExperiment({
      experiment: id,
      name,
      plantMaterial,
      explantType,
      baseMedium,
      notes,
      inoculatedOn: experiment.inoculatedOn,
      countsUnclear: experiment.countsUnclear,
      measurement,
    });
  expect(
    (await measure(sameDay(["germinated"], ["germinated", "ungerminated"])))
      .measurement,
  ).toEqual(sameDay(["germinated"], ["ungerminated", "germinated"]));
  await expect(measure(fixedCount(50, ["shoot"]))).rejects.toThrow(
    ClassInvalidError,
  );
  expect((await measure(measuredDay())).measurement).toEqual(measuredDay());
});

test("the database holds each baseline mode to its own fields", async () => {
  const experiment = await createExperiment({
    name: "Mode fields",
    inoculatedOn: INOCULATED,
  });
  const db = await database();
  const write = async (values: Partial<typeof experiments.$inferInsert>) => {
    await db
      .update(experiments)
      .set(values)
      .where(eq(experiments.id, experiment.id));
  };
  const germinated = ["germinated"];
  const refused: Partial<typeof experiments.$inferInsert>[] = [
    { numeratorClasses: [] },
    { denominatorClasses: null },
    { denominatorClasses: [] },
    { defaultInitialCount: 50 },
    { baselineMode: "fixed_count", denominatorClasses: null },
    { baselineMode: "fixed_count", defaultInitialCount: 50 },
    {
      baselineMode: "fixed_count",
      denominatorClasses: null,
      defaultInitialCount: 0,
    },
    { baselineMode: "same_day", denominatorClasses: null },
    { baselineMode: "same_day", denominatorClasses: ["ungerminated"] },
    { baselineMode: "same_day", defaultInitialCount: 50 },
  ];
  for (const values of refused) await expect(write(values)).rejects.toThrow();
  await write({
    baselineMode: "fixed_count",
    denominatorClasses: null,
    defaultInitialCount: 1,
  });
  await write({
    baselineMode: "same_day",
    numeratorClasses: germinated,
    denominatorClasses: germinated,
    defaultInitialCount: null,
  });
  await expect(
    (async () => {
      await db
        .update(experimentUnits)
        .set({ initialCount: 0 })
        .where(eq(experimentUnits.experimentId, experiment.id));
    })(),
  ).rejects.toThrow();
});

test("units start from their experiment's initial count unless they set their own", async () => {
  const experiment = await createExperiment({
    name: "Initial counts",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates: 2 }],
    measurement: fixedCount(50),
  });
  const units = await unitsOf(experiment.id);
  const [a1, a2] = [units.get("A-1")!, units.get("A-2")!];
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await recordManualReadings({
    experiment: experiment.id,
    observation: day.id,
    readings: [
      { unit: a1, tally: { germinated: 20 } },
      { unit: a2, tally: { germinated: 20 } },
    ],
  });
  const mean = async () =>
    (await experimentSummaryDetail(experiment.id))!.cells[0]!.rate!.mean;
  // One observation is enough, since nothing has to be measured first.
  expect(await mean()).toBe(0.4);

  expect(
    await setUnitInitialCounts({
      experiment: experiment.id,
      units: [a2],
      initialCount: 40,
    }),
  ).toEqual({ units: 1 });
  expect(await mean()).toBeCloseTo(0.45, 10);
  await expect(
    setUnitInitialCounts({
      experiment: experiment.id,
      units: { treatment: null, expected: 3 },
      initialCount: 40,
    }),
  ).rejects.toThrow(UnitSelectionConflictError);
  await expect(
    setUnitInitialCounts({
      experiment: experiment.id,
      units: [randomUUID()],
      initialCount: 40,
    }),
  ).rejects.toThrow(UnitNotFoundError);
  await setUnitInitialCounts({
    experiment: experiment.id,
    units: { treatment: null, expected: 2 },
    initialCount: null,
  });
  expect(await mean()).toBe(0.4);
});

test("a unit cannot set what its experiment does not divide by", async () => {
  const setting = async (measurement: ReturnType<typeof measuredDay>) => {
    const experiment = await createExperiment({
      name: `Setting ${measurement.baselineMode}`,
      inoculatedOn: INOCULATED,
      measurement,
    });
    const target = {
      experiment: experiment.id,
      units: [(await unitsOf(experiment.id)).get("A-1")!],
    };
    const { id: observation } = await createObservation({
      experiment: experiment.id,
      observedOn: INOCULATED,
      note: "",
    });
    return {
      baseline: () => setUnitBaselines({ ...target, observation }),
      initialCount: () => setUnitInitialCounts({ ...target, initialCount: 48 }),
    };
  };
  const refusal = ExperimentMeasurementConflictError;
  const measured = await setting(measuredDay());
  await measured.baseline();
  await expect(measured.initialCount()).rejects.toThrow(refusal);
  const fixed = await setting(fixedCount(50));
  await fixed.initialCount();
  await expect(fixed.baseline()).rejects.toThrow(refusal);
  const visible = await setting(sameDay());
  await expect(visible.baseline()).rejects.toThrow(refusal);
  await expect(visible.initialCount()).rejects.toThrow(refusal);
});
