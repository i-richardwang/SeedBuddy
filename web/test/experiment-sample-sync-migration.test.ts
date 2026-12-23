import { afterEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import { SEED_DETECTOR } from "../src/domain/models/builtins";
import { insertImportedAnnotations } from "../src/server/annotations/public";
import {
  removeModelSamples,
  syncSubscribedSamples,
} from "../src/server/corpus/public";
import { experiments, modelSamples } from "../src/server/infra/db/schema";
import {
  applyBefore,
  applyFrom,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MIGRATION = "0030_experiment_sample_sync";
const MODEL = SEED_DETECTOR.id;
const EXPERIMENT = crypto.randomUUID();
const KEPT = "a".repeat(64);
const TAKEN = "b".repeat(64);

let db: MigrationDatabase;
afterEach(() => db.close());

const addImage = (digest: string) =>
  db.rows(
    "insert into images(id,width,height,bytes,received_at) values($1,10,10,1,now())",
    [digest],
  );

/** An experiment as the previous version left it, with two confirmed photographs and no samples. */
async function seed() {
  await db.rows(
    `insert into models(id,name,classes,numerator_classes,denominator_classes,area,annotation)
     values($1,$1,$2,'["germinated"]',$3,$4,$5) on conflict (id) do nothing`,
    [
      MODEL,
      SEED_DETECTOR.classes,
      SEED_DETECTOR.denominatorClasses,
      SEED_DETECTOR.area,
      SEED_DETECTOR.annotation,
    ],
  );
  const treatment = crypto.randomUUID();
  const day = crypto.randomUUID();
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,
       numerator_classes,baseline_mode,denominator_classes)
     values($1,'Existing','','','','','2026-08-01',now(),$2,'["germinated"]','measured_day','["ungerminated","germinated"]')`,
    [EXPERIMENT, MODEL],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'A','',1)",
    [EXPERIMENT, treatment],
  );
  await db.rows(
    "insert into experiment_observations(experiment_id,id,observed_on,inoculated_on,note,created_at) values($1,$2,'2026-08-08','2026-08-01','',now())",
    [EXPERIMENT, day],
  );
  for (const [index, digest] of [KEPT, TAKEN].entries()) {
    const unit = crypto.randomUUID();
    await addImage(digest);
    await db.rows(
      "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,$3,$4)",
      [EXPERIMENT, unit, `A-${index + 1}`, treatment],
    );
    await db.rows(
      "insert into experiment_observation_images(experiment_id,observation_id,unit_id,id,image_id,filename) values($1,$2,$3,$4,$5,$6)",
      [EXPERIMENT, day, unit, crypto.randomUUID(), digest, `${index + 1}.jpg`],
    );
  }
}

test("existing experiments sync nothing until switched on, and what a person removes stays out", async () => {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
  await seed();
  await applyFrom(db, MIGRATION);
  expect(await db.rows("select sync_samples from experiments")).toEqual([
    { sync_samples: false },
  ]);

  const app = await db.application();
  const samples = async () =>
    (await app.select({ digest: modelSamples.imageId }).from(modelSamples))
      .map(({ digest }) => digest)
      .sort();
  await insertImportedAnnotations(
    MODEL,
    [KEPT, TAKEN].map((digest) => ({
      schemaVersion: 1,
      image: { digest, width: 10, height: 10 },
      instances: [],
    })),
    new Date(),
    app,
  );
  expect(await syncSubscribedSamples(MODEL, app)).toBe(0);

  await app
    .update(experiments)
    .set({ syncSamples: true })
    .where(eq(experiments.id, EXPERIMENT));
  expect(await syncSubscribedSamples(MODEL, app)).toBe(2);
  await removeModelSamples({ model: MODEL, digests: [TAKEN] }, app);
  expect(await syncSubscribedSamples(MODEL, app)).toBe(0);
  expect(await samples()).toEqual([KEPT]);

  // A removal keeps no image alive, and leaves with it.
  const forgotten = "c".repeat(64);
  await addImage(forgotten);
  await db.rows(
    "insert into model_sample_removals(model_id,image_id) values($1,$2)",
    [MODEL, forgotten],
  );
  await db.rows("delete from images where id=$1", [forgotten]);
  expect(await db.rows("select image_id from model_sample_removals")).toEqual([
    { image_id: TAKEN },
  ]);
});
