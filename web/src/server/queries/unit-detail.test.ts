import { randomUUID } from "node:crypto";

import { expect, test } from "bun:test";

import { requiredManualClasses } from "../../domain/experiments/measurement";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import { storeAnnotation } from "../annotations/public";
import { createObservation } from "../experiments/observations";
import {
  archiveExperiment,
  recordCultureEvents,
  recordManualReadings,
  unarchiveExperiment,
  updateExperiment,
} from "../experiments/public";
import { markImageUnclear, setImageDishOverride } from "../images/public";
import { database } from "../infra/db/client";
import { registerModel } from "../models/registry";
import { signInAs } from "../testing/auth";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  observedTwice,
  unitSeries,
  unitsOf,
} from "../testing/experiments";
import {
  analyzedWithDish,
  countedResult,
  FIXTURE_DISH,
  imageDigest,
} from "../testing/images";
import { seedDetectionResult } from "../testing/inference";
import { trainedVersion } from "../testing/models";
import { TEST_RUNTIME } from "../testing/workers";
import { experimentPage } from "./experiment-page";
import { experimentRecordsDetail } from "./experiment-records-detail";
import { unitWorkbench } from "./unit-workbench";

test("a unit page shows its newest image or the day asked, its place among the units, and whether it may go", async () => {
  const version = await trainedVersion("exp-observation-unit");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Unit series",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "S", replicates: 2 }],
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
    "S-1": "s-d1-s1",
    "S-2": "s-d1-s2",
  });
  await assignImages(experiment.id, day14.id, units, {
    "S-1": "s-d3-s1",
  });
  const ref = {
    experiment: experiment.id,
    unit: units.get("S-1")!,
  };

  const newest = await unitSeries(ref);
  expect(newest?.shown?.model.classes).toEqual(SEED_DETECTOR.classes);
  expect(newest?.shown?.observation.id).toBe(day14.id);
  expect(newest?.observations.map((item) => item.image?.state ?? null)).toEqual(
    ["pending", "pending"],
  );
  const latest = newest?.observations[1]?.image;
  expect(latest && [latest.width, latest.height]).toEqual([
    newest!.shown!.review.width,
    newest!.shown!.review.height,
  ]);
  expect(newest?.observation).toBe(day14.id);
  expect(newest?.navigation).toMatchObject({
    treatment: null,
    position: 1,
    total: 2,
    previous: null,
    next: { id: units.get("S-2")!, code: "S-2" },
    nextToReview: null,
    toReview: 0,
  });
  const second = await unitSeries(
    { ...ref, unit: units.get("S-2")! },
    { observation: day7.id },
  );
  expect(second?.navigation).toMatchObject({
    position: 2,
    previous: { id: units.get("S-1")!, code: "S-1" },
    next: null,
  });
  expect(second?.removable).toBeFalse();

  const earlier = await unitSeries(ref, { observation: day7.id });
  expect(earlier?.shown?.review.ref.digest).toBe(await imageDigest("s-d1-s1"));

  const lonely = await unitSeries({
    ...ref,
    unit: units.get("S-2")!,
  });
  expect(lonely?.shown?.observation.id).toBe(day7.id);
  expect(lonely?.observations[1]?.image).toBeNull();
  const missing = await unitSeries(
    { ...ref, unit: units.get("S-2")! },
    { observation: day14.id },
  );
  expect(missing?.observation).toBe(day14.id);
  expect(missing?.shown).toBeNull();
  expect(await unitSeries(ref, { observation: randomUUID() })).toBeNull();
  expect(
    await unitSeries({
      ...ref,
      unit: randomUUID(),
    }),
  ).toBeNull();
});

test("each day's photo tells where its dish is, to a model that reads dishes", async () => {
  const dishes = async (name: string, model: string) => {
    const experiment = await createExperiment({
      model,
      name,
      inoculatedOn: INOCULATED,
      treatments: [{ name: "S", replicates: 1 }],
    });
    const units = await unitsOf(experiment.id);
    for (const [observedOn, content] of [
      ["2026-08-08", "framed-found"],
      ["2026-08-15", "framed-drawn"],
      ["2026-08-22", "framed-whole"],
      ["2026-08-29", "framed-waiting"],
    ] as const) {
      const day = await createObservation({
        experiment: experiment.id,
        observedOn,
        note: "",
      });
      await assignImages(experiment.id, day.id, units, { "S-1": content });
    }
    await analyzedWithDish(await imageDigest("framed-found"));
    await setImageDishOverride({
      digest: await imageDigest("framed-drawn"),
      override: { kind: "dish", circle: { x: 30, y: 31, radius: 20 } },
    });
    await setImageDishOverride({
      digest: await imageDigest("framed-whole"),
      override: { kind: "full" },
    });
    const detail = await unitSeries({
      experiment: experiment.id,
      unit: units.get("S-1")!,
    });
    return detail?.observations.map((day) => day.image?.dish);
  };
  expect(await dishes("Dishes", SEED_DETECTOR.id)).toEqual([
    FIXTURE_DISH,
    { x: 30, y: 31, radius: 20 },
    null,
    null,
  ]);
  await registerModel(
    { ...SEED_DETECTOR, id: "whole-photos", area: "image" },
    await database(),
  );
  expect(await dishes("Whole photos", "whole-photos")).toEqual([
    null,
    null,
    null,
    null,
  ]);
});

test("the next unit to review is the first after this one, then around again", async () => {
  const version = await trainedVersion("exp-review-queue");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Review queue",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "Q", replicates: 4 }],
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day.id, units, {
    "Q-1": "queue-q1",
    "Q-2": "queue-q2",
    "Q-4": "queue-q4",
  });
  const queue = async (code: string) =>
    (
      await unitSeries(
        { experiment: experiment.id, unit: units.get(code)! },
        { observation: day.id },
      )
    )?.navigation;
  expect(await queue("Q-2")).toMatchObject({
    toReview: 2,
    nextToReview: { code: "Q-4" },
  });
  expect(await queue("Q-4")).toMatchObject({
    toReview: 2,
    nextToReview: { code: "Q-1" },
  });
  expect(await queue("Q-3")).toMatchObject({
    toReview: 3,
    nextToReview: { code: "Q-4" },
  });
  const ref = { experiment: experiment.id, observation: day.id };
  await recordCultureEvents({
    ...ref,
    units: [units.get("Q-1")!],
    type: "contaminated",
  });
  await recordManualReadings({
    ...ref,
    readings: [
      {
        unit: units.get("Q-2")!,
        tally: Object.fromEntries(
          requiredManualClasses(experiment.measurement, day).map((name) => [
            name,
            0,
          ]),
        ),
      },
    ],
  });
  await markImageUnclear({ digest: await imageDigest("queue-q4") });
  expect(await queue("Q-3")).toMatchObject({ toReview: 0, nextToReview: null });
  await updateExperiment({
    experiment: experiment.id,
    name: experiment.name,
    inoculatedOn: experiment.inoculatedOn,
    notes: "",
    baseMedium: "",
    explantType: "",
    plantMaterial: "",
    countsUnclear: true,
    measurement: experiment.measurement,
  });
  expect(await queue("Q-3")).toMatchObject({
    toReview: 1,
    nextToReview: { code: "Q-4" },
  });
});

test("a treatment the unit is not of gives way to every unit", async () => {
  const experiment = await createExperiment({
    name: "Stepping",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "A", replicates: 2 },
      { name: "B", replicates: 1 },
    ],
  });
  const units = await unitsOf(experiment.id);
  const ref = { experiment: experiment.id, unit: units.get("A-2")! };
  const of = await unitSeries(ref);
  const a = of!.unit.treatment;
  const b = of!.treatments.find((treatment) => treatment.id !== a)!.id;
  expect((await unitSeries(ref, { treatment: a }))?.navigation).toMatchObject({
    treatment: a,
    position: 2,
    total: 2,
    next: null,
  });
  expect(await unitWorkbench(ref, { treatment: b })).toEqual({
    instead: { treatment: null },
  });
  expect(of?.navigation).toMatchObject({
    treatment: null,
    position: 2,
    total: 3,
    next: { code: "B-1" },
  });
});

test("the day on show names who recorded its count and events, where that is known", async () => {
  const { experiment, units, first, second } =
    await observedTwice("Unit recorders");
  const { user } = await signInAs("member");
  const ref = { experiment: experiment.id, unit: units.get("A-3")! };
  const records = async (observation: string) =>
    (await unitSeries(ref, { observation }))?.records;
  await recordManualReadings(
    {
      experiment: experiment.id,
      observation: first.id,
      readings: [
        {
          unit: ref.unit,
          tally: Object.fromEntries(
            requiredManualClasses(experiment.measurement, first).map((name) => [
              name,
              2,
            ]),
          ),
        },
      ],
    },
    undefined,
    user.id,
  );
  await recordCultureEvents(
    {
      experiment: experiment.id,
      units: [ref.unit],
      observation: first.id,
      type: "contaminated",
    },
    undefined,
    user.id,
  );
  expect(await records(first.id)).toEqual([
    { record: "count", recordedBy: user.name },
    { record: "contaminated", recordedBy: user.name },
  ]);
  // The fixture counted this day without an account.
  expect(await records(second.id)).toEqual([]);
});

test("box scores are summarized for the units on show until the photo is reviewed, and kept from its archive", async () => {
  const version = await trainedVersion("exp-box-scores");
  const experiment = await createExperiment({
    model: version.modelId,
    name: "Box scores",
    inoculatedOn: INOCULATED,
    treatments: [{ name: "S", replicates: 2 }],
  });
  const units = await unitsOf(experiment.id);
  const day = await createObservation({
    experiment: experiment.id,
    observedOn: "2026-08-08",
    note: "",
  });
  await assignImages(experiment.id, day.id, units, {
    "S-1": "scores-s1",
    "S-2": "scores-s2",
  });
  const detect = async (content: string, scores: readonly number[]) => {
    const result = await countedResult(version, content, {
      germinated: scores.length,
    });
    await seedDetectionResult(
      { versionId: version.id, digest: await imageDigest(content) },
      {
        ...result,
        instances: result.instances.map((instance, index) => ({
          ...instance,
          score: scores[index]!,
        })),
      },
      { runtime: TEST_RUNTIME },
    );
  };
  await detect("scores-s1", [0.9, 0.5, 0.45, 0.3]);
  await detect("scores-s2", []);

  const ref = { experiment: experiment.id, unit: units.get("S-1")! };
  const summary = { boxes: 4, lowConfidenceCount: 2, minScore: 0.3 };
  const onUnit = async () =>
    (await unitSeries(ref))?.observations[0]?.image?.uncertainty;
  const onPage = async () => {
    const page = await experimentPage(experiment.id, {
      tab: "units",
      units: { treatment: null, page: 1, pageSize: 50 },
    });
    if (!page || "instead" in page || page.view.tab !== "units")
      throw new Error("No page of units");
    return page.view.units.rows.map((row) => row.cells[0]!.image!.uncertainty);
  };
  expect(await onUnit()).toEqual(summary);
  expect(await onPage()).toEqual([summary, null]);
  const whole = await experimentRecordsDetail(experiment.id);
  expect(whole?.images.map((image) => image.uncertainty)).toEqual([null, null]);

  await archiveExperiment({ experiment: experiment.id });
  expect(await onPage()).toEqual([summary, null]);
  await unarchiveExperiment({ experiment: experiment.id, followDefault: true });

  await storeAnnotation(
    { modelId: version.modelId, digest: await imageDigest("scores-s1") },
    [],
    null,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(await onUnit()).toBeNull();
  await archiveExperiment({ experiment: experiment.id });
  expect(await onPage()).toEqual([null, null]);
});
