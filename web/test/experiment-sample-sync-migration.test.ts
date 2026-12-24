import { afterEach, expect, test } from "bun:test";

import { SEED_DETECTOR } from "../src/domain/models/builtins";
import { insertImportedAnnotations } from "../src/server/annotations/public";
import {
  reconcileModelCorpus,
  removeModelSamples,
  setModelSampleSource,
} from "../src/server/corpus/public";
import {
  applyBefore,
  applyFrom,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MIGRATION = "0030_experiment_sample_sync";
const MODEL = "seeds";
const OTHER = "sprouts";

let db: MigrationDatabase;
afterEach(() => db.close());

/** A name the fixture gives an image, as the content address the tables hold. */
const digestOf = (name: string) =>
  Buffer.from(name).toString("hex").padEnd(64, "0");
const nameOf = (digest: string) =>
  Buffer.from(digest.replace(/(00)+$/, ""), "hex").toString();

/** Ids that sort by their first digits, so the test knows which one a dish keeps. */
const unitId = (rank: string) =>
  `${rank.padEnd(8, "0")}${"-0000".repeat(3)}-${"0".repeat(12)}`;

const addImage = (name: string) =>
  db.rows(
    "insert into images(id,width,height,bytes,received_at) values($1,10,10,1,now()) on conflict do nothing",
    [digestOf(name)],
  );

/** An experiment as the previous version left it, its units each with the photographs of the days. */
async function addExperiment(name: string, units: Record<string, string[]>) {
  const experiment = crypto.randomUUID();
  const treatment = crypto.randomUUID();
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,
       numerator_classes,baseline_mode,denominator_classes)
     values($1,$2,'','','','','2026-08-01',now(),$3,'["seed"]','measured_day','["seed"]')`,
    [experiment, name, MODEL],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'A','',1)",
    [experiment, treatment],
  );
  const days = Array.from(
    { length: Math.max(...Object.values(units).map((held) => held.length)) },
    () => crypto.randomUUID(),
  );
  for (const [index, day] of days.entries())
    await db.rows(
      "insert into experiment_observations(experiment_id,id,observed_on,inoculated_on,note,created_at) values($1,$2,$3,'2026-08-01','',now())",
      [experiment, day, `2026-08-0${index + 2}`],
    );
  for (const [index, [unit, held]] of Object.entries(units).entries()) {
    await db.rows(
      "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,$3,$4)",
      [experiment, unitId(unit), `A-${index + 1}`, treatment],
    );
    for (const [day, photo] of held.entries()) {
      await addImage(photo);
      await db.rows(
        "insert into experiment_observation_images(experiment_id,observation_id,unit_id,id,image_id,filename) values($1,$2,$3,$4,$5,$6)",
        [
          experiment,
          days[day],
          unitId(unit),
          crypto.randomUUID(),
          digestOf(photo),
          `${photo}.jpg`,
        ],
      );
    }
  }
  return experiment;
}

async function addSamples(
  model: string,
  split: "train" | "val",
  names: string[],
) {
  for (const name of names) {
    await addImage(name);
    await db.rows(
      "insert into model_samples(model_id,image_id,filename,added_at,split) values($1,$2,$3,now(),$4)",
      [model, digestOf(name), `${name}.jpg`, split],
    );
  }
}

/** A database the previous version wrote, with nothing in it but two models. */
async function before() {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
  for (const model of [MODEL, OTHER])
    await db.rows(
      `insert into models(id,name,classes,numerator_classes,denominator_classes,area,annotation)
       values($1,$1,'["seed"]','["seed"]','["seed"]','image',$2)`,
      [model, SEED_DETECTOR.annotation],
    );
}

async function samplesOf(model: string, split: "train" | "val") {
  const rows = await db.rows<{ image_id: string }>(
    "select image_id from model_samples where model_id=$1 and split=$2",
    [model, split],
  );
  return rows.map((row) => nameOf(row.image_id)).sort();
}

test("units that hold the same photograph become one dish, and so do all their photographs", async () => {
  await before();
  // The smallest id is at the far end of a chain that no single photograph spans.
  await addExperiment("X", { f1: ["a", "b"], c1: ["alone"], e2: ["one"] });
  await addExperiment("Y", { e1: ["b", "c"], d2: ["one", "two"] });
  await addExperiment("Z", { d1: ["c", "d"], c2: ["two"] });
  await addExperiment("W", { a1: ["d", "e"], b1: [] });
  await addImage("unplaced");
  await applyFrom(db, MIGRATION);
  const rows = await db.rows<{ id: string; dish_id: string }>(
    "select id, dish_id from experiment_units order by id",
  );
  expect(
    rows.map(({ id, dish_id }) => [id.slice(0, 2), dish_id.slice(0, 2)]),
  ).toEqual([
    ["a1", "a1"],
    ["b1", "b1"],
    ["c1", "c1"],
    ["c2", "c2"],
    ["d1", "a1"],
    ["d2", "c2"],
    ["e1", "a1"],
    ["e2", "c2"],
    ["f1", "a1"],
  ]);
  const photographs = await db.rows<{ id: string; dish_id: string | null }>(
    "select image.id, shown.dish_id from images image left join image_dishes shown on shown.image_id=image.id",
  );
  expect(
    Object.fromEntries(
      photographs.map(({ id, dish_id }) => [
        nameOf(id),
        dish_id?.slice(0, 2) ?? null,
      ]),
    ),
  ).toEqual({
    a: "a1",
    b: "a1",
    c: "a1",
    d: "a1",
    e: "a1",
    alone: "c1",
    one: "c2",
    two: "c2",
    unplaced: null,
  });
  await expect(
    db.rows("update experiment_units set dish_id = null"),
  ).rejects.toThrow();
});

test("samples of a dish the model trains on, or once did, all belong to training", async () => {
  await before();
  await addExperiment("X", {
    f1: ["sampled", "bridge"],
    c1: ["held", "held-too"],
    d1: ["frozen", "beside-frozen"],
    d2: ["offline", "beside-offline"],
    d3: ["scored", "beside-scored"],
  });
  await addExperiment("Y", { e1: ["bridge", "beside"] });
  await addSamples(MODEL, "train", ["sampled"]);
  await addSamples(MODEL, "val", [
    "beside",
    "held",
    "held-too",
    "beside-frozen",
    "beside-offline",
    "beside-scored",
    "unplaced",
  ]);
  await addSamples(OTHER, "val", ["beside", "beside-frozen", "beside-offline"]);
  await db.rows(
    `insert into training_snapshots(id,model_id,created_at,area,classes) values('s',$1,now(),'image','["seed"]')`,
    [MODEL],
  );
  for (const [name, split] of [
    ["frozen", "train"],
    ["scored", "val"],
  ] as const)
    await db.rows(
      "insert into training_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values('s',$1,$2,$3,$4)",
      [
        MODEL,
        digestOf(name),
        split,
        { schemaVersion: 1, image: { digest: digestOf(name) }, instances: [] },
      ],
    );
  await db.rows(
    `insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
     values('r',$1,now(),'{}','offline','{}',true)`,
    [MODEL],
  );
  await db.rows(
    "insert into training_record_train_images(record_id,model_id,image_id) values('r',$1,$2)",
    [MODEL, digestOf("offline")],
  );
  await applyFrom(db, MIGRATION);
  expect(await samplesOf(MODEL, "train")).toEqual([
    "beside",
    "beside-frozen",
    "beside-offline",
    "sampled",
  ]);
  expect(await samplesOf(MODEL, "val")).toEqual([
    "beside-scored",
    "held",
    "held-too",
    "unplaced",
  ]);
  // Another model never saw those dishes.
  expect(await samplesOf(OTHER, "train")).toEqual([]);
});

test("no experiment is a source until somebody adds it, and what a person removes stays out", async () => {
  await before();
  const experiment = await addExperiment("X", { a1: ["kept"], b1: ["taken"] });
  await applyFrom(db, MIGRATION);
  expect(await db.rows("select * from model_sample_sources")).toEqual([]);

  const app = await db.application();
  const reconcile = () =>
    app.transaction((tx) => reconcileModelCorpus(MODEL, tx));
  const samples = async () =>
    [
      ...(await samplesOf(MODEL, "train")),
      ...(await samplesOf(MODEL, "val")),
    ].sort();
  await insertImportedAnnotations(
    MODEL,
    ["kept", "taken"].map((name) => ({
      schemaVersion: 1,
      image: { digest: digestOf(name), width: 10, height: 10 },
      instances: [],
    })),
    new Date(),
    app,
  );
  expect(await reconcile()).toBe(0);
  const turn = (model: string) =>
    app.transaction((tx) =>
      setModelSampleSource({ model, experiment, enabled: true }, tx),
    );
  expect(await turn(MODEL)).toEqual({ added: 2 });
  await removeModelSamples({ model: MODEL, digests: [digestOf("taken")] }, app);
  expect(await reconcile()).toBe(0);
  expect(await samples()).toEqual(["kept"]);

  // Neither a removal nor a dish keeps an image stored, and both outlast it.
  const forgotten = digestOf("forgotten");
  const dish = unitId("d1");
  await addImage("forgotten");
  await db.rows(
    "insert into model_sample_removals(model_id,image_id) values($1,$2)",
    [MODEL, forgotten],
  );
  await db.rows("insert into image_dishes(image_id,dish_id) values($1,$2)", [
    forgotten,
    dish,
  ]);
  await db.rows("delete from images where id=$1", [forgotten]);
  expect(
    await db.rows(
      "select image_id from model_sample_removals order by image_id",
    ),
  ).toEqual(
    [forgotten, digestOf("taken")].sort().map((image_id) => ({ image_id })),
  );
  expect(
    await db.rows("select dish_id from image_dishes where image_id=$1", [
      forgotten,
    ]),
  ).toEqual([{ dish_id: dish }]);
  await expect(
    db.rows(
      "insert into model_sample_removals(model_id,image_id) values($1,'a.jpg')",
      [MODEL],
    ),
  ).rejects.toThrow("model_sample_removals_image_id_check");
  await expect(
    db.rows("insert into image_dishes(image_id,dish_id) values('a.jpg',$1)", [
      dish,
    ]),
  ).rejects.toThrow("image_dishes_image_id_check");
});

test("a source belongs to the model of its experiment, which keeps that model while it is one", async () => {
  await before();
  const [moved, deleted] = [
    await addExperiment("Moved", { a1: [] }),
    await addExperiment("Deleted", { b1: [] }),
  ];
  await applyFrom(db, MIGRATION);
  const add = (model: string, experiment: string) =>
    db.rows(
      "insert into model_sample_sources(model_id,experiment_id) values($1,$2)",
      [model, experiment],
    );
  await expect(add(OTHER, moved)).rejects.toThrow(
    /model_sample_sources_experiment_fk/,
  );
  await add(MODEL, moved);
  await add(MODEL, deleted);
  await db.rows("update experiments set name='Renamed' where id=$1", [moved]);
  const sources = () => db.rows("select * from model_sample_sources");
  expect(await sources()).toHaveLength(2);

  const move = () =>
    db.rows("update experiments set model_id=$2 where id=$1", [moved, OTHER]);
  await expect(move()).rejects.toThrow("model_sample_sources_experiment_fk");
  expect(await sources()).toHaveLength(2);
  await db.rows("delete from model_sample_sources where experiment_id=$1", [
    moved,
  ]);
  await move();
  expect(await sources()).toEqual([
    { model_id: MODEL, experiment_id: deleted },
  ]);
  // Nor does deleting the experiment take it from the model's sources.
  const remove = () =>
    db.rows("delete from experiments where id=$1", [deleted]);
  await expect(remove()).rejects.toThrow("model_sample_sources_experiment_fk");
  expect(await sources()).toHaveLength(1);
  await db.rows("delete from model_sample_sources");
  await remove();
  expect(await db.rows("select id from experiments")).toEqual([{ id: moved }]);
});
