import { afterEach, expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";

import { ExperimentSampleSourceError } from "../../domain/experiments/errors";
import { discardCancelledRuns } from "../annotation-runs/public";
import { storeAnnotation } from "../annotations/documents";
import { updateExperiment } from "../experiments/design";
import { createObservation } from "../experiments/observations";
import {
  deleteCultureEvent,
  deleteExperiment,
  recordCultureEvents,
  unassignObservationImage,
} from "../experiments/public";
import {
  clearImageUnclear,
  collectImages,
  markImageUnclear,
} from "../images/public";
import { followCorpusSync } from "../infra/corpus-sync";
import { database, transaction } from "../infra/db/client";
import { images, modelSampleSources } from "../infra/db/schema";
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
  listObservationImageRefs,
  unitsOf,
} from "../testing/experiments";
import { storeTexts } from "../testing/images";
import { listCorpusSamples } from "./records";
import { addModelSamples, removeModelSamples } from "./samples";
import { setSampleSplit } from "./splits";
import {
  enableBackgroundCorpusSync,
  reconcileCorpora,
  reconcileModelCorpus,
  setModelSampleSource,
} from "./subscriptions";

afterEach(() => followCorpusSync(() => {}));

/** A model without a version and an experiment on it, whose photographs are named by content. */
async function dishes(id: string, replicates: number, enabled = false) {
  const { id: model } = await createModel({ id, name: id, classes: ["seed"] });
  const experiment = await createExperiment({
    model,
    name: id,
    inoculatedOn: INOCULATED,
    treatments: [{ name: "A", replicates }],
  });
  const units = await unitsOf(experiment.id);
  const turn = (enabled: boolean) =>
    setModelSampleSource({ model, experiment: experiment.id, enabled });
  if (enabled) await turn(true);
  return {
    model,
    experiment,
    units,
    turn,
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
  };
}

const confirm = async (modelId: string, digests: string[]) => {
  for (const digest of digests)
    await storeAnnotation({ modelId, digest }, [], null, "reviewer", {
      kind: "save",
      complete: true,
    });
};

const reconcile = (model: string) =>
  transaction((db) => reconcileModelCorpus(model, db));

const sampled = async (model: string) =>
  (await listCorpusSamples(model)).map((sample) => sample.digest).sort();

test("adding a source brings in the photographs it counts and somebody confirmed", async () => {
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
  const sources = async () => {
    const detail = await modelDetail(model, "reader", undefined, "samples");
    if (detail?.tab !== "samples") throw new Error("not the samples tab");
    return detail.sources;
  };
  const state = {
    experiment: experiment.id,
    name: experiment.name,
    archived: false,
  };

  expect(await sources()).toEqual([{ ...state, enabled: false }]);
  expect(await reconcile(model)).toBe(0);

  expect(await turn(true)).toEqual({ added: 1 });
  expect(await turn(true)).toEqual({ added: 0 });
  expect(await sampled(model)).toEqual([ready]);
  expect(await sources()).toEqual([{ ...state, enabled: true }]);

  await confirm(model, [unconfirmed]);
  expect(await reconcile(model)).toBe(1);
  expect(await reconcile(model)).toBe(0);
  expect(await sampled(model)).toEqual([ready, unconfirmed].sort());

  // Nothing already in the samples leaves with the source or with a later mark.
  await markImageUnclear({ digest: ready });
  expect(await turn(false)).toEqual({ added: 0 });
  expect(await sources()).toEqual([{ ...state, enabled: false }]);
  expect(await sampled(model)).toEqual([ready, unconfirmed].sort());
});

test("a model draws only on its own experiments, and one it draws on stays as its source", async () => {
  const { model, experiment, turn } = await dishes("source-model", 1);
  const { id: other } = await createModel({
    id: "source-other",
    name: "Other",
    classes: ["seed"],
  });
  await expect(
    setModelSampleSource({
      model: other,
      experiment: experiment.id,
      enabled: true,
    }),
  ).rejects.toMatchObject({ category: "invalid_request" });
  await expect(
    setModelSampleSource({
      model,
      experiment: crypto.randomUUID(),
      enabled: true,
    }),
  ).rejects.toMatchObject({ category: "not_found" });

  await turn(true);
  const { plantMaterial, explantType, baseMedium, notes, measurement } =
    experiment;
  const change = () =>
    updateExperiment({
      experiment: experiment.id,
      name: experiment.name,
      plantMaterial,
      explantType,
      baseMedium,
      notes,
      measurement,
      inoculatedOn: experiment.inoculatedOn,
      countsUnclear: experiment.countsUnclear,
      model: other,
    });
  const sources = async () =>
    (await database())
      .select()
      .from(modelSampleSources)
      .where(eq(modelSampleSources.experimentId, experiment.id));
  await expect(change()).rejects.toThrow(ExperimentSampleSourceError);
  expect(await sources()).toEqual([
    { modelId: model, experimentId: experiment.id },
  ]);
  await turn(false);
  expect((await change()).modelId).toBe(other);

  await setModelSampleSource({
    model: other,
    experiment: experiment.id,
    enabled: true,
  });
  expect(await sources()).toEqual([
    { modelId: other, experimentId: experiment.id },
  ]);
  const remove = () => deleteExperiment({ experiment: experiment.id });
  await expect(remove()).rejects.toThrow(ExperimentSampleSourceError);
  expect(await sources()).toHaveLength(1);
  await setModelSampleSource({
    model: other,
    experiment: experiment.id,
    enabled: false,
  });
  await remove();
  expect(await sources()).toEqual([]);
});

test("a photograph that joins takes the side of its dish", async () => {
  const { model, photograph } = await dishes("sync-sides", 2, true);
  const first = await photograph("2026-08-08");
  await confirm(model, first.digests);
  expect(await reconcile(model)).toBe(2);
  for (const [index, split] of (["val", "train"] as const).entries())
    await setSampleSplit({ model, digest: first.digests[index]!, split });

  const second = await photograph("2026-08-15");
  await confirm(model, second.digests);
  expect(await reconcile(model)).toBe(2);
  const splits = new Map(
    (await listCorpusSamples(model)).map((row) => [row.digest, row.split]),
  );
  expect(second.digests.map((digest) => splits.get(digest)!)).toEqual([
    "val",
    "train",
  ]);
});

test("a photograph removed by hand stays out until it is added by hand", async () => {
  const { model, photograph, turn } = await dishes("sync-removal", 2, true);
  const { digests } = await photograph("2026-08-08");
  const [removed, kept] = digests as [string, string];
  await confirm(model, digests);
  await reconcile(model);
  await removeModelSamples({ model, digests: [removed] });

  expect(await reconcile(model)).toBe(0);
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
  expect(await reconcile(model)).toBe(0);
  expect(await add()).toEqual({ added: 1, existing: 0 });
  expect(await sampled(model)).toEqual([...digests].sort());
});

test("a photograph removed by hand stays out though it was collected and uploaded again", async () => {
  const id = "sync-forgotten";
  const { model, experiment, units, photograph } = await dishes(id, 1, true);
  const { observation, digests } = await photograph("2026-08-08");
  const [removed] = digests as [string];
  // Nobody has annotated it, so once it is out nothing keeps it stored.
  await addModelSamples({
    model,
    images: [{ digest: removed, filename: "A-1.jpg" }],
  });
  await removeModelSamples({ model, digests: [removed] });
  for (const ref of (await listObservationImageRefs(experiment.id)).values())
    await unassignObservationImage(ref);
  const later = new Date(Date.now() + 25 * 60 * 60 * 1000);
  expect(await collectImages(discardCancelledRuns, later)).toContain(removed);
  const stored = async () =>
    (await database()).$count(images, eq(images.id, removed));
  expect(await stored()).toBe(0);

  await assignImages(experiment.id, observation.id, units, {
    "A-1": `${id}-A-1-2026-08-08`,
  });
  expect(await stored()).toBe(1);
  await confirm(model, [removed]);
  expect(await reconcile(model)).toBe(0);
  expect(await sampled(model)).toEqual([]);
});

test("whatever lets a photograph count notes that the samples may be behind, once it is committed", async () => {
  const { model, experiment, units, photograph } = await dishes("marks", 2);
  let marks = 0;
  followCorpusSync(() => {
    marks += 1;
  });
  /** How many times the write, or none, said so. */
  const noted = async (write: () => Promise<unknown>) => {
    marks = 0;
    await write();
    return marks;
  };
  let day!: Awaited<ReturnType<typeof photograph>>;
  expect(
    await noted(async () => {
      day = await photograph("2026-08-08");
    }),
  ).toBe(1);
  const digest = day.digests[0]!;
  const ref = { modelId: model, digest };
  let revision: string | null = null;
  const review = (complete: boolean) => async () => {
    const saved = await storeAnnotation(ref, [], revision, "reviewer", {
      kind: "save",
      complete,
    });
    revision = saved.revisionId;
  };
  expect(await noted(review(false))).toBe(0);
  expect(await noted(review(true))).toBe(1);

  expect(await noted(() => markImageUnclear({ digest }))).toBe(0);
  await expect(
    transaction(async (db) => {
      await clearImageUnclear({ digest }, db);
      throw new Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect(marks).toBe(0);
  expect(await noted(() => clearImageUnclear({ digest }))).toBe(1);
  expect(await noted(() => clearImageUnclear({ digest }))).toBe(0);

  const { recorded } = await recordCultureEvents({
    experiment: experiment.id,
    observation: day.observation.id,
    units: [units.get("A-1")!],
    type: "contaminated",
  });
  expect(
    await noted(() =>
      deleteCultureEvent({
        experiment: experiment.id,
        event: recorded[0]!.event.id,
      }),
    ),
  ).toBe(1);
});

test("the follower brings a confirmed photograph in by itself, and again after a failure", async () => {
  const { model, photograph } = await dishes("followed", 2, true);
  const { digests } = await photograph("2026-08-08");
  const failures = spyOn(console, "error").mockImplementation(() => {});
  enableBackgroundCorpusSync();
  const arrived = async (count: number) => {
    const deadline = Date.now() + 5_000;
    while ((await sampled(model)).length < count) {
      if (Date.now() > deadline) throw new Error("no sample joined");
      await Bun.sleep(5);
    }
  };
  await confirm(model, [digests[0]!]);
  await arrived(1);
  await confirm(model, [digests[1]!]);
  await arrived(2);
  expect(failures).not.toHaveBeenCalled();
  failures.mockRestore();
});

test("reconciling touches only the models that are behind", async () => {
  const [behind, idle] = [
    await dishes("behind", 2, true),
    await dishes("idle", 1),
  ];
  const { digests } = await behind.photograph("2026-08-08");
  await confirm(behind.model, digests);
  const unasked = await idle.photograph("2026-08-08");
  await confirm(idle.model, unasked.digests);
  expect(await reconcileCorpora()).toBe(2);
  expect(await reconcileCorpora()).toBe(0);
  expect(await sampled(behind.model)).toEqual([...digests].sort());
  expect(await sampled(idle.model)).toEqual([]);
});

contendedTest("syncs that overlap add each photograph once", async () => {
  const { model, photograph } = await dishes("sync-race", 3, true);
  const { digests } = await photograph("2026-08-08");
  await confirm(model, digests);
  let syncs: Promise<number>[] = [];
  await transaction(async (db) => {
    await lockCorpus(model, db);
    syncs = [reconcile(model), reconcile(model)];
    await waitForLockContention(testDatabaseUrl!, 2);
  });
  expect((await Promise.all(syncs)).sort()).toEqual([0, 3]);
  expect(await sampled(model)).toEqual([...digests].sort());
});
