import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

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
import { manualReadingsRequestSchema } from "../../domain/experiments/schema";
import {
  fixedCount,
  measuredDay,
  sameDay,
  unitReading,
} from "../../domain/experiments/testing";
import { ClassInvalidError } from "../../domain/models/errors";
import { database } from "../infra/db/client";
import {
  experimentManualReadingRevisions,
  experimentManualReadings,
  users,
} from "../infra/db/schema";
import { createModel } from "../models/registry";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  type CountEntry,
  createExperiment,
  enterCounts,
  INOCULATED,
  recordsOf,
  unitSeries,
  unitsOf,
} from "../testing/experiments";
import { countedImageResult, imageDigest } from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { ultralyticsWorker as worker } from "../testing/workers";
import { recordCultureEvents } from "./culture-events";
import { deleteUnit, setUnitBaselines, updateExperiment } from "./design";
import { createObservation, deleteObservation } from "./observations";
import { publishRelease, readKeptResult } from "./releases";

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

  const readings = await enterCounts({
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

  const records = await recordsOf(experiment.id);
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

  await enterCounts({
    experiment: experiment.id,
    observation: day0.id,
    readings: [
      {
        unit: units.get("A-1")!,
        tally: { ungerminated: 4, germinated: 0 },
      },
    ],
  });
  const recounted = await recordsOf(experiment.id);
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

  await enterCounts({
    experiment: experiment.id,
    observation: day14.id,
    readings: [
      { unit: units.get("A-1")!, tally: { germinated: 18 } },
      { unit: units.get("A-2")!, tally: null },
    ],
  });
  const corrected = await recordsOf(experiment.id);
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
    enterCounts({
      experiment: experiment.id,
      observation: day0.id,
      readings: [{ unit, tally: { ungerminated: 4, shoots: 1 } }],
    }),
  ).rejects.toThrow(ClassInvalidError);
  await expect(
    enterCounts({
      experiment: experiment.id,
      observation: day0.id,
      readings: [{ unit, tally: { germinated: 4 } }],
    }),
  ).rejects.toThrow(ManualReadingConflictError);
  await expect(
    enterCounts({
      experiment: experiment.id,
      observation: day0.id,
      readings: [
        { unit: randomUUID(), tally: { ungerminated: 4, germinated: 0 } },
      ],
    }),
  ).rejects.toThrow(UnitNotFoundError);
  await expect(
    enterCounts({
      experiment: experiment.id,
      observation: randomUUID(),
      readings: [{ unit, tally: { ungerminated: 4, germinated: 0 } }],
    }),
  ).rejects.toThrow(ObservationNotFoundError);
  expect((await recordsOf(experiment.id)).manualReadings).toEqual([]);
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
      enterCounts({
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
  await enterCounts({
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
    enterCounts({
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

  await enterCounts({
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
  await enterCounts({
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
  const records = await recordsOf(experiment.id);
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
  await enterCounts({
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

async function countedByHand(name: string, replicates = 2) {
  const experiment = await createExperiment({
    name,
    inoculatedOn: INOCULATED,
    measurement: fixedCount(50),
    treatments: [{ name: "A", replicates }],
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  return {
    experiment,
    unit: (code: string) => units.get(code)!,
    day,
    enter: (readings: CountEntry[], by?: string) =>
      enterCounts(
        { experiment: experiment.id, observation: day.id, readings },
        undefined,
        by,
      ),
    history: async (code: string) =>
      (await unitSeries(
        { experiment: experiment.id, unit: units.get(code)! },
        { observation: day.id },
      ))!.manualHistory,
  };
}

test("every count, correction and withdrawal stays in the history, with who made it", async () => {
  const { unit, enter, history } = await countedByHand("Counted over again");
  const [first, second] = [
    (await signInAs("member")).user,
    (await signInAs("member")).user,
  ];
  const a1 = unit("A-1");
  expect(await history("A-1")).toEqual([]);

  await enter(
    [
      { unit: a1, tally: { germinated: 7 } },
      { unit: unit("A-2"), tally: { germinated: 9 } },
    ],
    first.id,
  );
  await enter([{ unit: a1, tally: { germinated: 8 } }], second.id);
  await enter([{ unit: a1, tally: null }], first.id);
  const [recounted] = await enter(
    [{ unit: a1, tally: { germinated: 8 } }],
    second.id,
  ).then((readings) => readings.filter((reading) => reading.unit === a1));

  const entries = await history("A-1");
  expect(
    entries.map(({ number, tally, recordedBy }) => [number, tally, recordedBy]),
  ).toEqual([
    [4, { germinated: 8 }, second.name],
    [3, null, first.name],
    [2, { germinated: 8 }, second.name],
    [1, { germinated: 7 }, first.name],
  ]);
  expect(recounted.revisionId).toBe(entries[0]!.id);
  expect(await history("A-2")).toHaveLength(1);

  // Each revision follows the one before it, across the withdrawal too.
  const db = await database();
  const stored = await db
    .select()
    .from(experimentManualReadingRevisions)
    .where(eq(experimentManualReadingRevisions.unitId, a1))
    .orderBy(experimentManualReadingRevisions.sequence);
  expect(stored.map((row) => row.parentRevisionId)).toEqual([
    null,
    ...stored.slice(0, -1).map((row) => row.id),
  ]);

  // The history keeps the names it was written with, whatever becomes of the accounts.
  await db.update(users).set({ name: "Renamed" }).where(eq(users.id, first.id));
  await db.delete(users).where(eq(users.id, second.id));
  expect(await history("A-1")).toEqual(entries);
});

test("a count that says nothing new adds no revision", async () => {
  const { unit, enter, history } = await countedByHand("Entered twice");
  const a1 = unit("A-1");
  // Withdrawing what was never entered is nothing either.
  expect(await enter([{ unit: a1, tally: null }])).toEqual([]);
  expect(await history("A-1")).toEqual([]);

  const [entered] = await enter([
    { unit: a1, tally: { germinated: 7, dead: 0 } },
  ]);
  expect(
    await enter([{ unit: a1, tally: { dead: 0, germinated: 7 } }]),
  ).toEqual([entered!]);
  expect(await history("A-1")).toHaveLength(1);
  // Zero is an answer; leaving the class out is not the same one.
  await enter([{ unit: a1, tally: { germinated: 7 } }]);
  expect(await history("A-1")).toHaveLength(2);
});

test("a count made on an outdated view is refused whole, and names the units that moved on", async () => {
  const { unit, enter, history } = await countedByHand("Two at once");
  const [a1, a2] = [unit("A-1"), unit("A-2")];
  const enterSeen = (
    seen: string | null,
    germinated: number | null,
    also: CountEntry[] = [],
  ) =>
    enter([
      {
        unit: a1,
        tally: germinated === null ? null : { germinated },
        expectedRevisionId: seen,
      },
      ...also,
    ]);
  const standing = async () => (await history("A-1"))[0]!.id;

  await enterSeen(null, 7);
  const seen = await standing();
  await enterSeen(seen, 8);

  for (const [stale, germinated] of [
    [seen, 9],
    [null, 9],
    [seen, null],
    // Even the number that stands: whoever sends it has not seen who else counted.
    [seen, 8],
  ] as const) {
    const refused = await enterSeen(stale, germinated, [
      { unit: a2, tally: { germinated: 1 } },
    ]).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ManualReadingConflictError);
    expect((refused as ManualReadingConflictError).details).toEqual({
      overtaken: [{ id: a1, code: "A-1" }],
    });
  }
  expect(await history("A-1")).toHaveLength(2);
  expect(await history("A-2")).toEqual([]);

  // Withdrawn, there is no count to name.
  await enterSeen(await standing(), null);
  await expect(enterSeen(seen, 9)).rejects.toThrow(ManualReadingConflictError);
  await enterSeen(null, 9);
  expect((await history("A-1")).map(({ tally }) => tally)).toEqual([
    { germinated: 9 },
    null,
    { germinated: 8 },
    { germinated: 7 },
  ]);
});

test("an entry has to say which count it replaces", () => {
  const request = (entry: Record<string, unknown>) =>
    manualReadingsRequestSchema.safeParse({
      experiment: randomUUID(),
      observation: randomUUID(),
      readings: [{ unit: randomUUID(), tally: { germinated: 4 }, ...entry }],
    });
  const omitted = request({});
  expect(omitted.success).toBeFalse();
  expect(omitted.error!.issues.map(({ path }) => path)).toEqual([
    ["readings", 0, "expectedRevisionId"],
  ]);
  expect(request({ expectedRevisionId: null }).success).toBeTrue();
  expect(request({ expectedRevisionId: randomUUID() }).success).toBeTrue();
});

test("a count entered before the measurement changed can be withdrawn, and its history stays whole", async () => {
  const { experiment, unit, enter, history } = await countedByHand(
    "Another measurement",
  );
  const [a1, a2] = [unit("A-1"), unit("A-2")];
  await enter([
    { unit: a1, tally: { germinated: 6 } },
    { unit: a2, tally: { germinated: 7 } },
  ]);
  await updateExperiment({
    experiment: experiment.id,
    name: experiment.name,
    plantMaterial: experiment.plantMaterial,
    explantType: experiment.explantType,
    notes: experiment.notes,
    baseMedium: experiment.baseMedium,
    inoculatedOn: experiment.inoculatedOn,
    countsUnclear: experiment.countsUnclear,
    measurement: { ...fixedCount(50), numeratorClasses: ["ungerminated"] },
  });

  // The other unit counted for the new measurement leaves this one as it was.
  await enter([{ unit: a2, tally: { germinated: 7, ungerminated: 1 } }]);
  expect((await history("A-1")).map(({ tally }) => tally)).toEqual([
    { germinated: 6 },
  ]);

  await enter([{ unit: a1, tally: null }]);
  expect(
    (await history("A-1")).map(({ number, tally }) => [number, tally]),
  ).toEqual([
    [2, null],
    [1, { germinated: 6 }],
  ]);
});

test("of two counts made from the same view, one is kept and the other refused", async () => {
  const { unit, enter, history } = await countedByHand("A race");
  const outcomes = await Promise.allSettled(
    [3, 4].map((germinated) =>
      enter([
        { unit: unit("A-1"), tally: { germinated }, expectedRevisionId: null },
      ]),
    ),
  );
  expect(outcomes.map(({ status }) => status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  expect(await history("A-1")).toHaveLength(1);
});

test("nobody rewrites the history or moves what stands past it", async () => {
  const { experiment, unit, day, enter, history } = await countedByHand(
    "Kept history",
    3,
  );
  const db = await database();
  const revisions = experimentManualReadingRevisions;
  const heads = experimentManualReadings;
  const [a1, a2] = [unit("A-1"), unit("A-2")];
  await enter([
    { unit: a1, tally: { germinated: 7 } },
    { unit: a2, tally: { germinated: 5 } },
  ]);
  await enter([{ unit: a1, tally: { germinated: 8 } }]);
  const [last, first] = await history("A-1");
  const standing = () =>
    db.select().from(heads).where(eq(heads.experimentId, experiment.id));
  const before = await standing();
  expect(before).toHaveLength(2);

  const immutable = "Manual reading revisions are immutable";
  const follow = "Manual reading heads follow revisions";
  const ofA1 = eq(revisions.unitId, a1);
  for (const [write, message] of [
    [
      db
        .update(revisions)
        .set({ tally: { germinated: 70 } })
        .where(ofA1),
      immutable,
    ],
    [db.delete(revisions).where(ofA1), immutable],
    [
      db.insert(heads).values({
        experimentId: experiment.id,
        unitId: unit("A-3"),
        observationId: day.id,
        revisionId: last!.id,
      }),
      follow,
    ],
    [
      db
        .update(heads)
        .set({ revisionId: first!.id })
        .where(eq(heads.unitId, a1)),
      follow,
    ],
    [db.delete(heads).where(eq(heads.unitId, a1)), follow],
  ] as const)
    await expect(write.execute()).rejects.toMatchObject({
      cause: { message: expect.stringContaining(message) },
    });
  expect(await history("A-1")).toHaveLength(2);
  expect(await standing()).toEqual(before);

  // A withdrawal written past the application takes what stands along all the same.
  await db.insert(revisions).values({
    id: randomUUID(),
    parentRevisionId: last!.id,
    experimentId: experiment.id,
    unitId: a1,
    observationId: day.id,
    tally: null,
    recordedAt: new Date(),
  });
  expect((await standing()).map(({ unitId }) => unitId)).toEqual([a2]);
});

test("the history outlives the unit and the observation it is about", async () => {
  const { experiment, unit, day, enter } =
    await countedByHand("Outlived history");
  const db = await database();
  const [a1, a2] = [unit("A-1"), unit("A-2")];
  const recorded = () =>
    db
      .select()
      .from(experimentManualReadingRevisions)
      .where(eq(experimentManualReadingRevisions.experimentId, experiment.id))
      .orderBy(experimentManualReadingRevisions.sequence);
  // Counted, corrected, withdrawn and counted again; published; and everything withdrawn.
  await enter([
    { unit: a1, tally: { germinated: 7 } },
    { unit: a2, tally: { germinated: 5 } },
  ]);
  await enter([{ unit: a1, tally: { germinated: 8 } }]);
  await enter([{ unit: a1, tally: null }]);
  await enter([
    { unit: a1, tally: { germinated: 9 } },
    { unit: a2, tally: { germinated: 6 } },
  ]);
  const release = await publishRelease({
    experiment: experiment.id,
    label: "Published",
    note: "",
  });
  await enter([
    { unit: a1, tally: null },
    { unit: a2, tally: null },
  ]);
  const whole = await recorded();
  expect(whole.map(({ unitId, tally }) => [unitId, tally])).toEqual([
    [a1, { germinated: 7 }],
    [a2, { germinated: 5 }],
    [a1, { germinated: 8 }],
    [a1, null],
    [a1, { germinated: 9 }],
    [a2, { germinated: 6 }],
    [a1, null],
    [a2, null],
  ]);

  await deleteObservation({ experiment: experiment.id, observation: day.id });
  expect(await recorded()).toEqual(whole);
  await deleteUnit({ experiment: experiment.id, unit: a1 });
  expect(await recorded()).toEqual(whole);
  // The published result still reads the counts it was published with.
  const { result } = (await readKeptResult(
    { experiment: experiment.id, release: release.id },
    db,
  ))!;
  expect(
    result.rows
      .filter((row) => row.unit.id === a1 || row.unit.id === a2)
      .map((row) => row.cells[0]!.manual?.tally),
  ).toEqual([{ germinated: 9 }, { germinated: 6 }]);
});
