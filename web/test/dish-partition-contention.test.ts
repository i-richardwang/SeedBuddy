import { expect } from "bun:test";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { failureCategory } from "../src/domain/errors";
import { discardCancelledRuns } from "../src/server/annotation-runs/runs";
import { storeAnnotation } from "../src/server/annotations/public";
import {
  addModelSamples,
  reconcileModelCorpus,
  removeModelSamples,
  setModelSampleSource,
  setSamplesSplit,
} from "../src/server/corpus/public";
import { createObservation } from "../src/server/experiments/observations";
import {
  addTreatment,
  archiveExperiment,
  deleteExperiment,
  listReleases,
  moveUnits,
  publishRelease,
  readArchivedResult,
  readKeptResult,
  unassignObservationImage,
} from "../src/server/experiments/public";
import { imageBlobKey } from "../src/server/images/keys";
import { collectImages } from "../src/server/images/public";
import { blobExists } from "../src/server/infra/blobs/store";
import {
  database,
  type Executor,
  transaction,
} from "../src/server/infra/db/client";
import { lockUnitRows } from "../src/server/infra/db/locks";
import {
  experimentObservationImages,
  experiments,
  experimentUnits,
  images,
  modelSamples,
  trainingSnapshotImages,
  trainingSnapshots,
} from "../src/server/infra/db/schema";
import { createModel } from "../src/server/models/public";
import { signInAs } from "../src/server/testing/auth";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../src/server/testing/contention";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  listObservationImageRefs,
  observedTwice,
  placePhotos,
  unitsOf,
} from "../src/server/testing/experiments";
import { storeTexts } from "../src/server/testing/images";
import { recipe } from "../src/server/testing/training";
import {
  controlTrainingRun,
  createTrainingRun,
} from "../src/server/training/public";
import { activeTrainingRun } from "../src/server/training/runs";

const account = (await signInAs("member")).user.id;

/** Whatever lost a race was refused for a reason; anything else, a deadlock above all, fails. */
function refusals(outcomes: PromiseSettledResult<unknown>[]) {
  return outcomes.flatMap((outcome) => {
    if (outcome.status === "fulfilled") return [];
    const category = failureCategory(outcome.reason);
    if (category !== "conflict" && category !== "not_found")
      throw outcome.reason;
    return [category];
  });
}

/** Starts every write while `hold` keeps their common lock, so each waits in a session of its own. */
async function together(
  hold: Parameters<typeof transaction<void>>[0],
  writes: (() => Promise<unknown>)[],
) {
  let started: Promise<PromiseSettledResult<unknown>[]> | undefined;
  await transaction(async (db) => {
    await hold(db);
    started = Promise.allSettled(writes.map((write) => write()));
    await waitForLockContention(testDatabaseUrl!, writes.length);
  });
  return started!;
}

/** Experiments of one model with units A-1, A-2…, and a way to photograph them on a day. */
async function photographed(name: string, model: string, replicates: number) {
  const experiment = await createExperiment({
    model,
    name,
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates }],
  });
  const units = await unitsOf(experiment.id);
  const day = async (index: number) =>
    (
      await createObservation({
        experiment: experiment.id,
        observedOn: `2026-08-${String(index + 2).padStart(2, "0")}`,
        note: "",
      })
    ).id;
  return { id: experiment.id, units, day };
}

async function detector(id: string) {
  return (await createModel({ id, name: id, classes: ["seed"] })).id;
}

const confirm = (modelId: string, digest: string) =>
  storeAnnotation({ modelId, digest }, [], null, "reviewer", {
    kind: "save",
    complete: true,
  });

contendedTest(
  "releases published while an experiment is archived are numbered apart and keep one result",
  async () => {
    const { experiment: source } = await observedTwice("Contended release");
    const experiment = source.id;
    const publish = (label: string) => () =>
      publishRelease({ experiment, label, note: "" });
    const outcomes = await together(
      async (db) => {
        await db
          .select({ id: experiments.id })
          .from(experiments)
          .where(eq(experiments.id, experiment))
          .for("update");
      },
      [
        publish("One"),
        () => archiveExperiment({ experiment }),
        publish("Two"),
        () => archiveExperiment({ experiment }),
        publish("Three"),
      ],
    );
    // An experiment is archived once; the other attempt finds it archived.
    expect(refusals(outcomes)).toEqual(["conflict"]);
    const db = await database();
    const releases = await listReleases(experiment, db);
    expect(releases.map(({ version }) => version)).toEqual([4, 3, 2, 1]);
    expect(releases.filter(({ kind }) => kind === "archived")).toHaveLength(1);
    const archived = await readArchivedResult(experiment, db);
    expect(archived?.release.kind).toBe("archived");
    for (const { id } of releases) {
      const kept = await readKeptResult({ experiment, release: id }, db);
      expect(kept?.result.rows).toEqual(archived!.result.rows);
    }
  },
);

contendedTest(
  "photographs shared by many experiments at once make one dish of all their units",
  async () => {
    const model = await detector("contended-dishes");
    const size = 8;
    const experimentsOf = [];
    for (let index = 0; index < size; index++)
      experimentsOf.push(
        await photographed(`Contended dish ${index}`, model, 3),
      );
    // Each holds its own photograph and its neighbour's, so only the whole ring is one dish. The
    // neighbours meet on the second day, half of them reaching for the photographs the other way.
    const days: string[] = [];
    for (const [index, held] of experimentsOf.entries()) {
      await assignImages(held.id, await held.day(0), held.units, {
        "A-1": `ring-a-${index}`,
        "A-2": `ring-b-${index}`,
      });
      days.push(await held.day(1));
    }
    // One experiment gave its photographs back, so it can go, though its units stay of those dishes.
    const doomed = await photographed("Contended dish doomed", model, 2);
    await assignImages(doomed.id, await doomed.day(0), doomed.units, {
      "A-1": "ring-a-0",
      "A-2": "ring-b-3",
    });
    for (const ref of (await listObservationImageRefs(doomed.id)).values())
      await unassignObservationImage(ref);
    const spare = await addTreatment({
      experiment: experimentsOf[0]!.id,
      name: "B",
      factor: null,
      note: "",
      replicates: 1,
    });
    const outcomes = await together(lockUnitRows, [
      ...experimentsOf.map((held, index) => async () => {
        const next = (index + 1) % size;
        const [a, b] = await storeTexts([`ring-a-${next}`, `ring-b-${next}`]);
        // Each also marks its photographs, before it waits for the others to join their dishes.
        const photos = [
          { unit: held.units.get("A-1")!, digest: a!, filename: "a.jpg" },
          { unit: held.units.get("A-2")!, digest: b!, filename: "b.jpg" },
        ].map((photo) => ({ ...photo, unclear: true }));
        return placePhotos({
          experiment: held.id,
          observation: days[index]!,
          images: index % 2 ? photos : photos.reverse(),
        });
      }),
    ]);
    expect(refusals(outcomes)).toEqual([]);

    // Writes of several units at once, and a whole experiment leaving, meet one more join.
    const [first] = experimentsOf;
    const newcomer = await photographed("Contended dish late", model, 2);
    const arrival = await newcomer.day(0);
    expect(
      refusals(
        await together(lockUnitRows, [
          () =>
            assignImages(newcomer.id, arrival, newcomer.units, {
              "A-1": "ring-a-5",
              "A-2": "ring-b-2",
            }),
          () =>
            moveUnits({
              experiment: first!.id,
              treatment: spare.id,
              units: [first!.units.get("A-3")!, first!.units.get("A-2")!],
            }),
          () => deleteExperiment({ experiment: doomed.id }),
        ]),
      ),
    ).toEqual([]);
    const db = await database();
    const rows = await db
      .select({
        code: experimentUnits.code,
        id: sql<string>`${experimentUnits.id}::text`,
        dish: experimentUnits.dishId,
      })
      .from(experimentUnits)
      .where(
        inArray(
          experimentUnits.experimentId,
          [...experimentsOf, newcomer].map(({ id }) => id),
        ),
      )
      .orderBy(asc(experimentUnits.id));
    for (const code of ["A-1", "A-2"]) {
      const dishes = new Set(
        rows.filter((row) => row.code === code).map(({ dish }) => dish),
      );
      expect(dishes.size).toBe(1);
    }
    // A unit nothing was photographed with keeps to itself.
    for (const { code, id, dish } of rows)
      if (code !== "A-1" && code !== "A-2") expect(dish).toBe(id);
  },
  60_000,
);

/** The dishes, by the photographs' units, that a set of images puts on both sides. */
async function divided(
  table: typeof modelSamples | typeof trainingSnapshotImages,
  model: string,
) {
  const set =
    table === trainingSnapshotImages
      ? trainingSnapshotImages.snapshotId
      : table.modelId;
  return (await database())
    .select({ dish: experimentUnits.dishId })
    .from(table)
    .innerJoin(
      experimentObservationImages,
      eq(experimentObservationImages.imageId, table.imageId),
    )
    .innerJoin(
      experimentUnits,
      and(
        eq(
          experimentUnits.experimentId,
          experimentObservationImages.experimentId,
        ),
        eq(experimentUnits.id, experimentObservationImages.unitId),
      ),
    )
    .where(eq(table.modelId, model))
    .groupBy(set, experimentUnits.dishId)
    .having(sql`count(distinct ${table.split}) > 1`);
}

contendedTest(
  "samples join, are confirmed, frozen and collected around each other without a dish divided or an image lost",
  async () => {
    const db = await database();
    const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const collect = () => collectImages(discardCancelledRuns, later);
    for (let round = 0; round < 4; round++) {
      const model = await detector(`contended-corpus-${round}`);
      const name = (text: string) => `corpus-${round}-${text}`;
      const own = await photographed(name("own"), model, 4);
      const other = await photographed(name("other"), model, 4);
      const contents: string[] = [];
      for (let day = 0; day < 3; day++)
        for (const [held, label] of [
          [own, "own"],
          [other, "other"],
        ] as const) {
          // On the first day both experiments hold the same photographs, of the same dishes.
          const photos = Object.fromEntries(
            [...held.units.keys()].map((code) => [
              code,
              name(`${day === 0 ? "shared" : label}-${code}-${day}`),
            ]),
          );
          await assignImages(held.id, await held.day(day), held.units, photos);
          contents.push(...Object.values(photos));
        }
      const digests = await storeTexts([...new Set(contents)]);
      // Enough to train on from the start; the rest is confirmed while everything else happens.
      for (const digest of digests.slice(0, 8)) await confirm(model, digest);
      for (const { id } of [own, other])
        await setModelSampleSource({ model, experiment: id, enabled: true });
      // One dish on each side that nothing below moves, or a run could find a side empty.
      const [, , trains, validates] = digests as [
        string,
        string,
        string,
        string,
      ];
      await setSamplesSplit({ model, digests: [trains], split: "train" });
      await setSamplesSplit({ model, digests: [validates], split: "val" });
      // Nothing refers to these, so whoever comes first decides whether they stay.
      const loose = await storeTexts([name("loose-1"), name("loose-2")]);

      const start = () =>
        createTrainingRun(model, { recipe, targetWorkerId: null }, account);
      const reconcile = () =>
        transaction((tx) => reconcileModelCorpus(model, tx));
      const outcomes = await Promise.allSettled([
        ...digests.slice(8).map((digest) => confirm(model, digest)),
        start(),
        reconcile(),
        collect(),
        ...loose.map((digest) =>
          addModelSamples({
            model,
            images: [{ digest, filename: "loose.jpg" }],
          }),
        ),
        setSamplesSplit({ model, digests: digests.slice(0, 2), split: "val" }),
        reconcile(),
        collect(),
        start(),
      ]);
      const failed = refusals(outcomes);
      // One run at a time, and a loose photograph may have been collected before it was added.
      expect(failed.filter((why) => why === "conflict")).toHaveLength(1);
      expect(failed.length).toBeLessThanOrEqual(1 + loose.length);

      const run = outcomes
        .flatMap((outcome) =>
          outcome.status === "fulfilled" ? [outcome.value] : [],
        )
        .find(
          (value): value is Awaited<ReturnType<typeof start>> =>
            typeof value === "object" &&
            value !== null &&
            "snapshotId" in value,
        )!;
      expect(await divided(trainingSnapshotImages, model)).toEqual([]);
      await controlTrainingRun(
        model,
        run.id,
        run.attempt,
        { action: "cancel" },
        account,
      );

      // Started afterwards, a run has everything that was confirmed, whoever brought it in.
      const complete = await start();
      const frozen = await db
        .select({ digest: trainingSnapshotImages.imageId })
        .from(trainingSnapshotImages)
        .where(eq(trainingSnapshotImages.snapshotId, complete.snapshotId));
      expect(frozen.map(({ digest }) => digest).sort()).toEqual(
        [...digests].sort(),
      );
      await controlTrainingRun(
        model,
        complete.id,
        complete.attempt,
        { action: "cancel" },
        account,
      );
      expect(await divided(trainingSnapshotImages, model)).toEqual([]);
      expect(await divided(modelSamples, model)).toEqual([]);

      await collect();
      const samples = await db
        .select({ digest: modelSamples.imageId })
        .from(modelSamples)
        .innerJoin(images, eq(images.id, modelSamples.imageId))
        .where(eq(modelSamples.modelId, model));
      expect(samples.length).toBeGreaterThanOrEqual(digests.length);
      for (const { digest } of samples)
        expect(await blobExists(imageBlobKey(digest))).toBe(true);
    }
  },
  60_000,
);

/**
 * A model that has trained on a photograph, no longer among its samples, and validates on another.
 * `join` gives the two to one unit, on two days, which makes them one dish.
 */
async function seenAndValidating(name: string) {
  const model = await detector(name);
  const held = await photographed(name, model, 1);
  const contents = [`${name}-seen`, `${name}-validating`];
  const [seen, train, validating, apart] = (await storeTexts([
    contents[0]!,
    `${name}-train`,
    contents[1]!,
    `${name}-apart`,
  ])) as [string, string, string, string];
  await addModelSamples({
    model,
    images: [seen, train, validating, apart].map((digest) => ({
      digest,
      filename: "photo.jpg",
    })),
  });
  await setSamplesSplit({ model, digests: [seen, train], split: "train" });
  await setSamplesSplit({ model, digests: [validating, apart], split: "val" });
  for (const digest of [seen, train, validating, apart])
    await confirm(model, digest);
  const start = () =>
    createTrainingRun(model, { recipe, targetWorkerId: null }, account);
  const cancel = ({ id, attempt }: Awaited<ReturnType<typeof start>>) =>
    controlTrainingRun(model, id, attempt, { action: "cancel" }, account);
  await cancel(await start());
  await removeModelSamples({ model, digests: [seen] });
  await assignImages(held.id, await held.day(0), held.units, {
    "A-1": contents[0]!,
  });
  const second = await held.day(1);
  return {
    model,
    validating,
    start,
    cancel,
    join: (db?: Executor) =>
      placePhotos(
        {
          experiment: held.id,
          observation: second,
          images: [
            {
              unit: held.units.get("A-1")!,
              digest: validating,
              filename: "photo.jpg",
              unclear: true,
            },
          ],
        },
        db,
      ),
    async frozenSplit({ snapshotId }: { snapshotId: string }) {
      const [row] = await (
        await database()
      )
        .select({ split: trainingSnapshotImages.split })
        .from(trainingSnapshotImages)
        .where(
          and(
            eq(trainingSnapshotImages.snapshotId, snapshotId),
            eq(trainingSnapshotImages.imageId, validating),
          ),
        );
      return row!.split;
    },
  };
}

contendedTest(
  "a run that starts while two dishes are being joined waits, and finds them one",
  async () => {
    const corpus = await seenAndValidating("contended-join-first");
    let started: ReturnType<typeof corpus.start> | undefined;
    await transaction(async (db) => {
      await corpus.join(db);
      started = corpus.start();
      await waitForLockContention(testDatabaseUrl!);
    });
    const run = await started!;
    expect(await corpus.frozenSplit(run)).toBe("train");
    await corpus.cancel(run);
  },
  30_000,
);

contendedTest(
  "no two dishes are joined between checking a run's samples and freezing them",
  async () => {
    const corpus = await seenAndValidating("contended-freeze-first");
    const joined = { committed: false };
    let started: ReturnType<typeof corpus.start> | undefined;
    let joining: Promise<unknown> | undefined;
    await transaction(async (db) => {
      // Reads pass this and inserts do not, so the run stops once everything else is checked.
      await db.execute(
        sql`lock table ${trainingSnapshots} in share row exclusive mode`,
      );
      started = corpus.start();
      await waitForLockContention(testDatabaseUrl!);
      joining = corpus.join().then(() => {
        joined.committed = true;
      });
      await waitForLockContention(testDatabaseUrl!, 2);
      expect(joined.committed).toBe(false);
    });
    // They were two dishes when the run froze its samples, and nobody had said otherwise.
    const run = await started!;
    expect(await corpus.frozenSplit(run)).toBe("val");
    await corpus.cancel(run);
    await joining;
    const next = await corpus.start();
    expect(await corpus.frozenSplit(next)).toBe("train");
    await corpus.cancel(next);
  },
  30_000,
);

contendedTest(
  "runs freeze their samples while dishes are joined all around them, and nobody is stuck",
  async () => {
    for (let round = 0; round < 6; round++) {
      const name = `contended-freeze-${round}`;
      const corpora = await Promise.all(
        ["one", "two"].map((part) => seenAndValidating(`${name}-${part}`)),
      );
      // A third experiment joins the dishes of both models, marking the same photographs unclear.
      const bridge = await photographed(`${name}-bridge`, corpora[0]!.model, 2);
      const days = [await bridge.day(0), await bridge.day(1)];
      const photographs = corpora.map(({ validating }) => validating);
      const place = (index: number) => () =>
        placePhotos({
          experiment: bridge.id,
          observation: days[index]!,
          images: ["A-1", "A-2"].map((code, unit) => ({
            unit: bridge.units.get(code)!,
            digest: photographs[(unit + index) % 2]!,
            filename: "photo.jpg",
            unclear: true,
          })),
        });
      const outcomes = await Promise.allSettled([
        ...corpora.flatMap(({ model, start, join }) => [
          start(),
          join().then(start),
          transaction((tx) => reconcileModelCorpus(model, tx)),
        ]),
        place(0)(),
      ]);
      // Two runs of one model meet, and the later is refused; nothing else is.
      expect(refusals(outcomes)).toEqual(["conflict", "conflict"]);
      for (const corpus of corpora) {
        const db = await database();
        const active = await activeTrainingRun(corpus.model, db);
        await corpus.cancel(active!);
        const last = await corpus.start();
        expect(await corpus.frozenSplit(last)).toBe("train");
        await corpus.cancel(last);
      }
    }
  },
  60_000,
);
