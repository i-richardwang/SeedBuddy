import { expect, test } from "bun:test";

import type { ExperimentUpdate } from "../../domain/experiments/schema";
import { storeAnnotation } from "../annotations/documents";
import { createObservation } from "../experiments/observations";
import {
  recordCultureEvents,
  updateExperiment as saveExperiment,
} from "../experiments/public";
import { markImageUnclear } from "../images/public";
import { transaction } from "../infra/db/client";
import { createModel, lockCorpus } from "../models/public";
import { modelDetail } from "../queries/public";
import {
  contendedTest,
  testDatabaseUrl,
  waitForLockContention,
} from "../testing/contention";
import {
  assignImages,
  createExperiment,
  INOCULATED,
  unitsOf,
} from "../testing/experiments";
import { storeTexts } from "../testing/images";
import { listCorpusSamples } from "./records";
import { addModelSamples, removeModelSamples, setSampleSplit } from "./samples";
import { clearUnclearMark, syncSubscribedSamples } from "./subscriptions";

/** A model without a version and an experiment on it, whose photographs are named by content. */
async function dishes(id: string, replicates: number, syncSamples = false) {
  const { id: model } = await createModel({ id, name: id, classes: ["seed"] });
  const experiment = await createExperiment({
    model,
    name: id,
    inoculatedOn: INOCULATED,
    syncSamples,
    treatments: [{ name: "A", replicates }],
  });
  const units = await unitsOf(experiment.id);
  return {
    model,
    experiment,
    units,
    async photograph(observedOn: string, codes = [...units.keys()]) {
      const observation = await createObservation({
        experiment: experiment.id,
        observedOn,
        note: "",
      });
      const contents = Object.fromEntries(
        codes.map((code) => [code, `${id}-${code}-${observedOn}`]),
      );
      await assignImages(experiment.id, observation.id, units, contents);
      return {
        observation,
        digests: await storeTexts(Object.values(contents)),
      };
    },
    /** Saves the experiment as it is, but for the setting. */
    turn: (sync: boolean | undefined) => {
      const { name, plantMaterial, explantType, baseMedium, notes } =
        experiment;
      const { inoculatedOn, countsUnclear, measurement } = experiment;
      const update: ExperimentUpdate = {
        experiment: experiment.id,
        name,
        plantMaterial,
        explantType,
        baseMedium,
        notes,
        inoculatedOn,
        countsUnclear,
        measurement,
        syncSamples: sync,
      };
      return saveExperiment(update);
    },
  };
}

const confirm = async (modelId: string, digests: string[]) => {
  for (const digest of digests)
    await storeAnnotation({ modelId, digest }, [], null, "reviewer", {
      kind: "save",
      complete: true,
    });
};

const sampled = async (model: string) =>
  (await listCorpusSamples(model)).map((sample) => sample.digest).sort();

test("switching an experiment on adds the photographs it counts and somebody confirmed", async () => {
  const { model, experiment, units, photograph, turn } = await dishes(
    "sync-switch",
    5,
  );
  const { observation, digests } = await photograph("2026-08-08");
  const [ready, unclear, contaminated, unconfirmed, partial] = digests as [
    string,
    string,
    string,
    string,
    string,
  ];
  await confirm(model, [ready, unclear, contaminated]);
  await storeAnnotation(
    { modelId: model, digest: partial },
    [],
    null,
    "reviewer",
    { kind: "save", complete: false },
  );
  await markImageUnclear({ digest: unclear });
  await recordCultureEvents({
    experiment: experiment.id,
    observation: observation.id,
    units: [units.get("A-3")!],
    type: "contaminated",
  });
  const syncing = async () =>
    (await modelDetail(model, "reader", undefined, "samples"))!
      .syncingExperiments;

  expect(experiment.syncSamples).toBe(false);
  expect(await syncSubscribedSamples(model)).toBe(0);
  expect(await syncing()).toBe(0);

  expect((await turn(true)).syncSamples).toBe(true);
  expect(await sampled(model)).toEqual([ready]);
  expect(await syncing()).toBe(1);

  await confirm(model, [unconfirmed]);
  expect(await syncSubscribedSamples(model)).toBe(1);
  expect(await syncSubscribedSamples(model)).toBe(0);
  expect(await sampled(model)).toEqual([ready, unconfirmed].sort());

  // An update that does not mention the setting leaves it alone.
  expect((await turn(undefined)).syncSamples).toBe(true);
  // Nothing already in the samples leaves with the setting or with a later mark.
  await markImageUnclear({ digest: ready });
  await turn(false);
  expect(await sampled(model)).toEqual([ready, unconfirmed].sort());
});

test("a synced photograph takes the side of its dish", async () => {
  const { model, photograph } = await dishes("sync-sides", 2, true);
  const first = await photograph("2026-08-08");
  await confirm(model, first.digests);
  expect(await syncSubscribedSamples(model)).toBe(2);
  for (const [index, split] of (["val", "train"] as const).entries())
    await setSampleSplit({ model, digest: first.digests[index]!, split });

  const second = await photograph("2026-08-15");
  await confirm(model, second.digests);
  expect(await syncSubscribedSamples(model)).toBe(2);
  const splits = new Map(
    (await listCorpusSamples(model)).map((row) => [row.digest, row.split]),
  );
  expect(second.digests.map((digest) => splits.get(digest))).toEqual([
    "val",
    "train",
  ]);
});

test("a photograph removed by hand stays out until it is added by hand", async () => {
  const { model, photograph, turn } = await dishes("sync-removal", 2, true);
  const { digests } = await photograph("2026-08-08");
  const [removed, kept] = digests as [string, string];
  await confirm(model, digests);
  await syncSubscribedSamples(model);
  await removeModelSamples({ model, digests: [removed] });

  expect(await syncSubscribedSamples(model)).toBe(0);
  await turn(false);
  await turn(true);
  expect(await sampled(model)).toEqual([kept]);

  const add = () =>
    addModelSamples({
      model,
      images: [{ digest: removed, filename: "back.jpg" }],
    });
  expect(await add()).toEqual({ added: 1, existing: 0 });
  await removeModelSamples({ model, digests: [removed] });
  expect(await syncSubscribedSamples(model)).toBe(0);
  expect(await add()).toEqual({ added: 1, existing: 0 });
  expect(await sampled(model)).toEqual([...digests].sort());
});

test("clearing an unclear mark lets a confirmed photograph join, with the mark or not at all", async () => {
  const { model, photograph } = await dishes("sync-unclear", 1, true);
  const { digests } = await photograph("2026-08-08");
  const digest = digests[0]!;
  await markImageUnclear({ digest });
  await confirm(model, [digest]);
  expect(await syncSubscribedSamples(model)).toBe(0);

  await expect(
    transaction(async (db) => {
      await clearUnclearMark({ digest }, db);
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect(await sampled(model)).toEqual([]);

  expect(await clearUnclearMark({ digest })).toEqual({ digest, cleared: true });
  expect(await sampled(model)).toEqual([digest]);
  expect(await clearUnclearMark({ digest })).toEqual({
    digest,
    cleared: false,
  });
});

contendedTest("syncs that overlap add each photograph once", async () => {
  const { model, photograph } = await dishes("sync-race", 3, true);
  const { digests } = await photograph("2026-08-08");
  await confirm(model, digests);
  let syncs: Promise<number>[] = [];
  await transaction(async (db) => {
    await lockCorpus(model, db);
    syncs = [syncSubscribedSamples(model), syncSubscribedSamples(model)];
    await waitForLockContention(testDatabaseUrl!, 2);
  });
  expect((await Promise.all(syncs)).sort()).toEqual([0, 3]);
  expect(await sampled(model)).toEqual([...digests].sort());
});
