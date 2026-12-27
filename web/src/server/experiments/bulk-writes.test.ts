import { expect, test } from "bun:test";
import { eq, inArray, sql } from "drizzle-orm";

import { database, queryBatches, transaction } from "../infra/db/client";
import {
  experimentCultureEvents,
  experimentManualReadingRevisions,
  experimentManualReadings,
  experimentObservationImages,
  experimentUnits,
  imageDishes,
  images,
  photoInbox,
} from "../infra/db/schema";
import { signInAs } from "../testing/auth";
import { createExperiment, INOCULATED } from "../testing/experiments";
import { recordCultureEvents } from "./culture-events";
import { recordManualReadings } from "./manual-readings";
import {
  assignObservationImages,
  recordObservation,
} from "./observation-images";
import { createObservation } from "./observations";
import { listManualReadings, listUnits } from "./records";

// PostgreSQL binds at most 65,535 parameters in a statement, and one revision takes eight.
const TREATMENTS = 42;
const REPLICATES = 200;
const UNITS = TREATMENTS * REPLICATES;

test("one write reaches every unit of an experiment larger than a statement has room for", async () => {
  const { id: experiment } = await createExperiment({
    name: "Bulk writes",
    inoculatedOn: INOCULATED,
    treatments: Array.from({ length: TREATMENTS }, (_, index) => ({
      name: `T${index + 1}`,
      replicates: REPLICATES,
    })),
  });
  const db = await database();
  const units = (await listUnits(experiment, db)).map(({ id }) => id);
  expect(units).toHaveLength(UNITS);
  const day = await createObservation({
    experiment,
    observedOn: "2026-08-08",
    note: "",
  });

  const enter = async (count: (index: number) => number | null) => {
    const standing = new Map(
      (await listManualReadings(experiment, db)).map(({ unit, revisionId }) => [
        unit,
        revisionId,
      ]),
    );
    return transaction((tx) =>
      recordManualReadings(
        {
          experiment,
          observation: day.id,
          readings: units.map((unit, index) => {
            const germinated = count(index);
            return {
              unit,
              tally:
                germinated === null
                  ? null
                  : { ungerminated: 20, germinated, dead: 0 },
              expectedRevisionId: standing.get(unit) ?? null,
            };
          }),
        },
        tx,
      ),
    );
  };
  expect(await enter((index) => index % 20)).toHaveLength(UNITS);
  const corrected = await enter((index) => (index % 20) + 1);
  expect(new Map(corrected.map((row) => [row.unit, row.tally]))).toEqual(
    new Map(
      units.map((unit, index) => [
        unit,
        { ungerminated: 20, germinated: (index % 20) + 1, dead: 0 },
      ]),
    ),
  );
  expect(await enter(() => null)).toEqual([]);
  expect(
    await db.$count(
      experimentManualReadingRevisions,
      eq(experimentManualReadingRevisions.experimentId, experiment),
    ),
  ).toBe(3 * UNITS);
  expect(
    await db.$count(
      experimentManualReadings,
      eq(experimentManualReadings.experimentId, experiment),
    ),
  ).toBe(0);

  const digests = Array.from({ length: UNITS }, (_, index) =>
    `b${index.toString(16)}`.padStart(64, "0"),
  );
  for (const batch of queryBatches(digests))
    await db.insert(images).values(
      batch.map((id) => ({
        id,
        width: 1,
        height: 1,
        bytes: 1,
        receivedAt: new Date(),
      })),
    );
  const photos = (shift: number, replaced: boolean) =>
    units.map((unit, index) => ({
      unit,
      digest: digests[(index + shift) % UNITS]!,
      filename: "photo.jpg",
      replaces: replaced ? digests[index]! : null,
      unclear: true,
    }));
  const placed = await transaction((tx) =>
    assignObservationImages(
      { experiment, observation: day.id, images: photos(0, false) },
      tx,
    ),
  );
  expect(placed.assigned).toBe(UNITS);
  const dishes = async () => {
    const [row] = await db
      .select({
        shown: sql<number>`count(distinct ${imageDishes.dishId})::int`,
        apart: sql<number>`count(*) filter (where ${imageDishes.dishId} is distinct from ${experimentUnits.dishId})::int`,
      })
      .from(experimentObservationImages)
      .leftJoin(
        imageDishes,
        eq(imageDishes.imageId, experimentObservationImages.imageId),
      )
      .innerJoin(
        experimentUnits,
        eq(experimentUnits.id, experimentObservationImages.unitId),
      )
      .where(eq(experimentObservationImages.experimentId, experiment));
    return row;
  };
  expect(await dishes()).toEqual({ shown: UNITS, apart: 0 });
  // Each unit takes its neighbour's photograph, so in one write they all turn out to be one dish.
  await transaction((tx) =>
    assignObservationImages(
      { experiment, observation: day.id, images: photos(1, true) },
      tx,
    ),
  );
  expect(await dishes()).toEqual({ shown: 1, apart: 0 });

  const later = await recordObservation({
    experiment,
    observedOn: "2026-08-15",
    note: "",
    images: [],
  });
  const events = await transaction((tx) =>
    recordCultureEvents(
      {
        experiment,
        observation: later.id,
        units: { treatment: null, expected: UNITS },
        type: "contaminated",
      },
      tx,
    ),
  );
  expect(events.recorded).toHaveLength(UNITS);
  expect(
    await db.$count(
      experimentCultureEvents,
      eq(experimentCultureEvents.experimentId, experiment),
    ),
  ).toBe(UNITS);

  // Without their bytes, they would be in the way of every test that looks for images to analyze.
  await db
    .delete(experimentObservationImages)
    .where(eq(experimentObservationImages.experimentId, experiment));
  for (const batch of queryBatches(digests))
    await db.delete(images).where(inArray(images.id, batch));
}, 120_000);

test("bulk replacement returns displaced photos to the owner's inbox in batches", async () => {
  const count = 600;
  const owner = (await signInAs("member")).user.id;
  const { id: experiment } = await createExperiment({
    name: "Bulk inbox displacement",
    inoculatedOn: INOCULATED,
    treatments: [
      { name: "T1", replicates: 200 },
      { name: "T2", replicates: 200 },
      { name: "T3", replicates: 200 },
    ],
  });
  const db = await database();
  const units = (await listUnits(experiment, db)).map(({ id }) => id);
  const day = await createObservation({
    experiment,
    observedOn: "2026-08-08",
    note: "",
  });
  const firstBatch = Array.from({ length: count }, (_, index) =>
    `c${index.toString(16)}`.padStart(64, "0"),
  );
  const secondBatch = Array.from({ length: count }, (_, index) =>
    `d${index.toString(16)}`.padStart(64, "0"),
  );
  for (const batch of queryBatches([...firstBatch, ...secondBatch]))
    await db.insert(images).values(
      batch.map((id) => ({
        id,
        width: 1,
        height: 1,
        bytes: 1,
        receivedAt: new Date(),
      })),
    );
  await transaction((tx) =>
    assignObservationImages(
      {
        experiment,
        observation: day.id,
        images: units.map((unit, index) => ({
          unit,
          digest: firstBatch[index]!,
          filename: `old-${index}.jpg`,
          replaces: null,
          unclear: false,
        })),
      },
      tx,
      owner,
    ),
  );
  await transaction((tx) =>
    assignObservationImages(
      {
        experiment,
        observation: day.id,
        images: units.map((unit, index) => ({
          unit,
          digest: secondBatch[index]!,
          filename: `new-${index}.jpg`,
          replaces: firstBatch[index]!,
          unclear: false,
        })),
      },
      tx,
      owner,
    ),
  );
  expect(await db.$count(photoInbox, eq(photoInbox.ownerId, owner))).toBe(
    count,
  );
  const returned = await db
    .select({ id: photoInbox.imageId })
    .from(photoInbox)
    .where(eq(photoInbox.ownerId, owner));
  expect(returned.map((row) => row.id).sort()).toEqual([...firstBatch].sort());
  await db.delete(photoInbox).where(eq(photoInbox.ownerId, owner));
  await db
    .delete(experimentObservationImages)
    .where(eq(experimentObservationImages.experimentId, experiment));
  for (const batch of queryBatches([...firstBatch, ...secondBatch]))
    await db.delete(images).where(inArray(images.id, batch));
}, 60_000);
