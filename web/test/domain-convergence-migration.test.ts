import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { z } from "zod";

import historicalClaim from "../../tests/fixtures/contracts/training-claim.json";
import journal from "../drizzle/meta/_journal.json";
import { detectionResultSchema } from "../src/domain/detection/schema";
import { experimentResult } from "../src/domain/experiments/result";
import {
  DEFAULT_MODEL_ANNOTATION,
  modelVersionSchema,
} from "../src/domain/models/schema";
import { experimentWorkbook } from "../src/features/experiments/workbook";
import {
  changesetDetail,
  decideImageSuggestions,
} from "../src/server/annotations/public";
import { addModelSamples, setSampleSplit } from "../src/server/corpus/samples";
import { setExperimentVersionPin } from "../src/server/experiments/lifecycle";
import { experimentDesign } from "../src/server/experiments/public";
import type { Executor } from "../src/server/infra/db/client";
import { connect } from "../src/server/infra/db/connection";
import { modelVersions as modelVersionsCheck } from "../src/server/infra/db/schema";
import { experimentRecords } from "../src/server/queries/experiment-records";
import { versionOptions } from "../src/server/queries/model-options";

const MIGRATION = "0022_domain_model_convergence";

async function applyUpTo0021(
  exec: (statement: string) => Promise<unknown>,
  before = MIGRATION,
) {
  for (const { tag } of journal.entries.filter((e) => e.tag < before)) {
    for (const statement of (await Bun.file(`drizzle/${tag}.sql`).text()).split(
      "--> statement-breakpoint",
    )) {
      if (statement.trim()) await exec(statement);
    }
  }
}

async function applyConvergence(exec: (statement: string) => Promise<unknown>) {
  // Run statements separately so rollback cannot hide a late preflight check.
  for (const statement of (
    await Bun.file(`drizzle/${MIGRATION}.sql`).text()
  ).split("--> statement-breakpoint")) {
    if (statement.trim()) await exec(statement);
  }
}

async function seedLegacyModel(db: PGlite, id: string) {
  await db.query(
    `insert into models(id,name,task,classes,counted_classes,area,annotation)
     values($1,$1,'object_detection','["a","b"]','["a"]','image','{}')`,
    [id],
  );
}

async function seedLegacyExperiment(db: PGlite) {
  const id = crypto.randomUUID();
  await db.query(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at)
     values($1,$2,'','','','','2026-01-01',now())`,
    [id, id],
  );
  return id;
}

async function seedLegacyObservation(
  db: PGlite,
  exp: string,
  day: number,
  model: string,
  classes: string[],
) {
  const id = crypto.randomUUID();
  await db.query(
    `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,model_id,counted_classes,created_at)
     values($1,$2,'2026-01-01',$3,'',$4,$5,now())`,
    [exp, id, `2026-01-0${day}`, model, JSON.stringify(classes)],
  );
  return id;
}

for (const fallback of ["seed-detector", "alpha"]) {
  test(`0022 preserves historical readings and binds empty experiments to ${fallback}`, async () => {
    const db = new PGlite();
    try {
      await applyUpTo0021((s) => db.exec(s));
      for (const id of new Set(["alpha", "beta", fallback]))
        await seedLegacyModel(db, id);
      const occupied = await seedLegacyExperiment(db);
      const empty = await seedLegacyExperiment(db);
      const treatment = crypto.randomUUID();
      const unit = crypto.randomUUID();
      await db.query(
        "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
        [occupied, treatment],
      );
      await db.query(
        "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,'T-1',$3)",
        [occupied, unit, treatment],
      );
      for (const [index, classes] of [["a"], ["b", "a"]].entries()) {
        const day = await seedLegacyObservation(
          db,
          occupied,
          index + 1,
          "beta",
          classes,
        );
        const digest = String(index + 1).repeat(64);
        const revision = crypto.randomUUID();
        await db.query(
          "insert into images(id,width,height,bytes,received_at) values($1,100,100,100,now())",
          [digest],
        );
        await db.query(
          "insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename) values($1,$2,$3,$4,$5,'unit.jpg')",
          [occupied, crypto.randomUUID(), unit, day, digest],
        );
        await db.query(
          "insert into annotation_revisions(id,image_id,model_id,actor,source,before_complete,complete,ops,delta,created_at) values($1,$2,'beta','reviewer','legacy',false,true,'[]','{}',now())",
          [revision, digest],
        );
        await db.query(
          "insert into annotations(image_id,model_id,document,updated_at,revision_id) values($1,'beta',$2,now(),$3)",
          [
            digest,
            JSON.stringify({
              schemaVersion: 1,
              image: { digest, width: 100, height: 100 },
              instances: classes.map((name, i) => ({
                id: String(i),
                class: name,
                bbox: { x: i * 20, y: 0, width: 10, height: 10 },
              })),
            }),
            revision,
          ],
        );
      }
      const readings = async (binding: "o" | "e") =>
        (
          await db.query(`
            select o.observed_on::text as day, o.counted_classes, a.tally
            from experiment_observations o join experiments e on e.id=o.experiment_id
            join experiment_observation_images i on i.experiment_id=e.id and i.observation_id=o.id
            join annotations a on a.image_id=i.image_id and a.model_id=${binding}.model_id
            order by o.observed_on`)
        ).rows;
      const before = await readings("o");
      expect(before).toEqual([
        { day: "2026-01-01", counted_classes: ["a"], tally: { a: 1 } },
        {
          day: "2026-01-02",
          counted_classes: ["b", "a"],
          tally: { a: 1, b: 1 },
        },
      ]);
      await applyConvergence((s) => db.exec(s));
      expect(await readings("e")).toEqual(before);
      expect(
        (
          await db.query(
            "select id,model_id,pinned_version_id,archived_at from experiments",
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining([
          {
            id: occupied,
            model_id: "beta",
            pinned_version_id: null,
            archived_at: null,
          },
          {
            id: empty,
            model_id: fallback,
            pinned_version_id: null,
            archived_at: null,
          },
        ]),
      );
    } finally {
      await db.close();
    }
  });
}

test("0022 aborts mixed observation models before changing any schema", async () => {
  const db = new PGlite();
  try {
    await applyUpTo0021((s) => db.exec(s));
    await seedLegacyModel(db, "a");
    await seedLegacyModel(db, "b");
    const exp = await seedLegacyExperiment(db);
    await seedLegacyObservation(db, exp, 1, "a", ["a"]);
    await seedLegacyObservation(db, exp, 2, "b", ["b"]);
    await expect(applyConvergence((s) => db.exec(s))).rejects.toThrow(
      `Mixed observation models in experiments: ${exp}`,
    );
    expect(
      (
        await db.query(
          "select model_id from experiment_observations order by observed_on",
        )
      ).rows,
    ).toEqual([{ model_id: "a" }, { model_id: "b" }]);
    expect(
      (
        await db.query(
          "select column_name from information_schema.columns where table_name='experiments' and column_name in ('model_id','archived_at','pinned_version_id')",
        )
      ).rows,
    ).toEqual([]);
  } finally {
    await db.close();
  }
});

test("0022 preserves experiments when the legacy model catalog is empty", async () => {
  const db = new PGlite();
  try {
    await applyUpTo0021((s) => db.exec(s));
    await seedLegacyExperiment(db);
    await applyConvergence((s) => db.exec(s));
    expect(
      (
        await db.query(
          "select e.model_id, m.counted_classes from experiments e join models m on m.id=e.model_id",
        )
      ).rows,
    ).toEqual([
      {
        model_id: "seed-detector",
        counted_classes: ["ungerminated", "germinated", "dead"],
      },
    ]);
  } finally {
    await db.close();
  }
});

test("0022 collapses legacy datasets into non-null model samples, tags, and scope labels", async () => {
  const db = new PGlite();
  try {
    await applyUpTo0021((s) => db.exec(s));
    const [a, b, c] = [1, 2, 3].map(
      (n) => `00000000-0000-4000-8000-00000000000${n}`,
    );
    const [one, two, three, four, five] = ["1", "2", "3", "4", "5"].map((ch) =>
      ch.repeat(64),
    );
    await db.exec(`
      insert into models(id,name,task,classes,counted_classes,area,annotation)
        select id,id,'object_detection','["seed"]','["seed"]','image','{}' from unnest(array['alpha','beta']) id;
      insert into datasets(id,name,model_id,created_at) values('${a}','Spring','alpha',now()),('${b}','Summer','alpha',now()),('${c}','Empty','beta',now());
      insert into images(id,width,height,bytes,received_at) select id,1,1,1,now() from unnest(array['${one}','${two}','${three}','${four}','${five}']) id;
      insert into dataset_images(dataset_id,image_id,filename,added_at,split) values
        ('${b}','${one}','later','2020-01-02','train'),('${a}','${one}','first','2020-01-01','val'),
        ('${b}','${two}','tie-loses','2020-02-01',null),('${a}','${two}','tie-wins','2020-02-01','val'),
        ('${a}','${three}','three',now(),null),('${a}','${four}','four',now(),null),('${a}','${five}','five',now(),'val');
      insert into dataset_snapshots(id,dataset_id,model_id,classes,area,created_at) values('snap','${a}','alpha','["seed"]','image',now());
      insert into training_records(id,model_id,created_at,recipe,dataset_snapshot_id) values('run','alpha',now(),'{}','snap');
      insert into training_jobs(id,model_id,dataset_snapshot_id,attempt,status) values('run','alpha','snap',0,'queued');
      insert into dataset_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values
        ('snap','alpha','${four}','val','{}'),('snap','alpha','${five}','train','{}');
    `);
    await applyConvergence((s) => db.exec(s));
    const samples = (
      await db.query<{ filename: string; split: string }>(
        "select filename,split from model_samples order by image_id",
      )
    ).rows;
    expect(samples.map((row) => row.filename)).toEqual([
      "first",
      "tie-wins",
      "three",
      "four",
      "five",
    ]);
    expect(samples[0]!.split).toBe("train");
    expect(samples[1]!.split).toBe("val");
    expect(["train", "val"]).toContain(samples[2]!.split);
    expect(samples[3]!.split).toBe("val");
    expect(samples[4]!.split).toBe("train");
    expect(
      (
        await db.query(
          "select added_at = '2020-01-01'::timestamptz as earliest from model_samples where filename='first'",
        )
      ).rows,
    ).toEqual([{ earliest: true }]);
    expect(
      (await db.query("select scope_label from training_jobs")).rows,
    ).toEqual([{ scope_label: "Spring" }]);
    expect(
      (await db.query("select id,name from model_sample_tags order by id"))
        .rows,
    ).toEqual([
      { id: a, name: "Spring" },
      { id: b, name: "Summer" },
      { id: c, name: "Empty" },
    ]);
    expect(
      (await db.query("select count(*)::int as n from model_sample_tag_items"))
        .rows,
    ).toEqual([{ n: 7 }]);
    await expect(
      db.exec(
        `insert into model_sample_tag_items values('${c}','alpha','${one}')`,
      ),
    ).rejects.toThrow();
    await db.exec(
      `delete from model_sample_tags where id='${a}';delete from models where id='beta'`,
    );
    expect(
      (await db.query("select count(*)::int as n from model_samples")).rows,
    ).toEqual([{ n: 5 }]);
    expect(
      (
        await db.query(
          "select to_regclass('datasets') as sets,to_regclass('dataset_images') as members",
        )
      ).rows,
    ).toEqual([{ sets: null, members: null }]);
  } finally {
    await db.close();
  }
});

async function historicalReading(experiment: string, db: Executor) {
  const design = await experimentDesign(experiment, db);
  const result = experimentResult(await experimentRecords(design!, db));
  return {
    reading: result.rows[0]!.cells[0]!.reading,
    workbook: experimentWorkbook(result, "2026-01-03", null),
  };
}

async function verifyFullUpgrade(url: string, populated: boolean) {
  const connection = await connect(url);
  const db = connection.db;
  const run = async (text: string) => db.execute(sql.raw(text));
  const image = "a".repeat(64);
  const other = "b".repeat(64);
  const future = "c".repeat(64);
  const digest = "d".repeat(64);
  const exp = crypto.randomUUID();
  const batch = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const finishedRun = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const revision = crypto.randomUUID();
  const datasetId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const oldChangeset = "ffffffff-ffff-ffff-ffff-000000000001";
  const legacySweep = "00000000-0000-0000-0000-000000000001";
  const treatment = crypto.randomUUID();
  const unit = crypto.randomUUID();
  const day = crypto.randomUUID();
  const recipe = historicalClaim.run.recipe;
  const producer = {
    modelVersionId: "traditional-v1",
    artifactDigest: digest,
    runtime: { fingerprint: image },
  };
  const outcome = {
    schemaVersion: 1 as const,
    image: { digest: other, width: 10, height: 10 },
    producer,
    instances: [
      {
        id: "one",
        class: "seed",
        bbox: { x: 1, y: 2, width: 3, height: 4 },
        score: 0.8,
      },
    ],
  };

  try {
    const unified = "0021_unified_annotation";
    await applyUpTo0021(run, unified);
    if (populated) {
      const corpus = {
        description: "Field trial",
        snapshotId: null,
        fingerprint: null,
        trainDigests: [future, other],
      };
      const artifact = {
        kind: "ultralytics",
        digest,
        weights: { digest, bytes: 123 },
        inference: {
          mode: "whole_image",
          confidence: 0.4,
          imageSize: 768,
          maxDetections: 300,
          endToEnd: false,
        },
        validation: {
          precision: 0,
          recall: 0,
          map50: 0,
          map50To95: 0,
          fitness: 0,
        },
        training: recipe,
      };
      const source = {
        kind: "import",
        bundleDigest: image,
        provenance: {
          dataset: corpus,
          selectedEpoch: 1,
          codeRevision: null,
          effectiveParameters: {},
          evaluation: {
            description: "Trial",
            calibration: "Confidence",
            metrics: {},
          },
        },
      };
      const oldOutcome = {
        ...outcome,
        producer: {
          ...producer,
          runtime: { ...producer.runtime, adapter: "traditional" },
        },
        quality: { status: "ok", warnings: [] },
        diagnostics: { metrics: { focus: 1 } },
      };

      for (const statement of [
        "insert into users(id,name,email,email_verified,role,created_at,updated_at) values ('owner','Owner','owner@test',true,'member',now(),now())",
        `insert into models(id,name,task,classes,counted_classes,area,annotation) values ('m','Model','object_detection','["seed"]','["seed"]','image','${JSON.stringify(DEFAULT_MODEL_ANNOTATION)}')`,
        `insert into images(id,width,height,bytes,received_at) values ('${image}',10,10,1,now()),('${other}',10,10,1,now())`,
        `insert into unclear_images values ('${image}')`,
        `insert into datasets(id,name,model_id,created_at) values ('${datasetId}','Spring','m',now())`,
        `insert into dataset_images(dataset_id,image_id,filename,added_at) values ('${datasetId}','${image}','A.jpg',now()),('${datasetId}','${other}','B.jpg',now())`,
        `insert into photo_batches values ('${batch}','owner','Old','2020-01-01'),('${finishedRun}','owner','New','2021-01-01')`,
        `insert into photo_batch_photos values ('${batch}','${image}','earliest.jpg'),('${finishedRun}','${image}','later.jpg'),('${finishedRun}','${other}','other.jpg')`,
        `insert into annotation_changesets(id,model_id,title,actor,instructions_hash,created_at) values ('${oldChangeset}','m','','agent','x',now())`,
        `insert into annotation_changeset_images(changeset_id,image_id,full_scan) values ('${oldChangeset}','${image}',true)`,
        `insert into annotation_revisions(id,image_id,model_id,changeset_id,actor,source,before_complete,complete,ops,delta,created_at) values ('${revision}','${image}','m','${oldChangeset}','legacy','legacy',false,true,'[]','{"before":[],"after":[]}',now())`,
        `insert into annotations(image_id,model_id,revision_id,document,updated_at,complete) values ('${image}','m','${revision}','{"image":{"digest":"${image}"},"instances":[]}',now(),true)`,
        `insert into annotation_runs(id,image_id,model_id,definition,status,completed,total,created_at,updated_at,result) values ('${finishedRun}','${image}','m','{}','succeeded',1,1,now(),now(),'{"changesetId":"${oldChangeset}","document":{"instances":[]}}'),('historical-run','${other}','m','{"baseRevisionId":"${revision}","inputUncertainIds":null,"config":{"rules":"Box every seed","halo":4}}','running',0,1,now(),now(),null)`,
        `insert into annotation_runs(id,image_id,model_id,definition,status,completed,total,created_at,updated_at,result)
          values ('${legacySweep}','${other}','m','{"scope":[{"x":0,"y":0,"width":10,"height":10}]}','succeeded',1,1,now(),now(),
          '{"document":{"instances":[{"id":"old-box","class":"seed","bbox":{"x":1,"y":1,"width":2,"height":2}}]}}')`,
        `insert into annotation_tasks(run_id,task_id,region) values ('${finishedRun}','finished','{}'),('historical-run','active','{}')`,
        `insert into annotation_previews(run_id,task_id,proposal_id,response) values ('${finishedRun}','finished','p','{}'),('historical-run','active','q','{}')`,
        `insert into model_versions(id,model_id,created_at,classes,source,artifact) values ('traditional-v1','m',now(),'["seed"]','{"kind":"builtin","definition":"traditional-v1"}','{"kind":"traditional","digest":"${digest}"}')`,
        "update models set current_version_id='traditional-v1'",
        `insert into experiments(id,name,inoculated_on,created_at,plant_material,explant_type,base_medium,notes) values ('${exp}','Legacy','2026-01-01',now(),'','','','')`,
        `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,model_id,counted_classes,created_at) values ('${exp}','${day}','2026-01-01','2026-01-02','','m','["seed"]',now())`,
        `insert into experiment_treatments(experiment_id,id,name,note,position) values ('${exp}','${treatment}','T','',1)`,
        `insert into experiment_units(experiment_id,id,code,treatment_id) values ('${exp}','${unit}','T-1','${treatment}')`,
        `insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename) values ('${exp}','${crypto.randomUUID()}','${unit}','${day}','${other}','only-detection.jpg')`,
        `insert into inference_tasks(image_id,model_version_id,status,created_at,available_at) values ('${image}','traditional-v1','queued',now(),now()), ('${other}','traditional-v1','queued',now(),now())`,
        `insert into inference_outcomes(image_id,model_version_id,recorded_at,document) values ('${other}','traditional-v1',now(),'${JSON.stringify(oldOutcome)}')`,
        `insert into model_versions(id,model_id,created_at,classes,source,artifact,weights_key,selected_epoch) values ('yolo','m',now(),'["seed"]','${JSON.stringify(source)}','${JSON.stringify(artifact)}','existing/object-key',1)`,
        `insert into dataset_snapshots(id,dataset_id,model_id,created_at,classes,area) values ('snapshot','${datasetId}','m',now(),'["seed"]','image')`,
        `insert into dataset_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values ('snapshot','m','${image}','train','{"image":{"digest":"${image}"}}')`,
        `insert into training_records(id,model_id,created_at,recipe,dataset_snapshot_id) values ('managed','m',now(),'${JSON.stringify(recipe)}','snapshot')`,
        "insert into training_jobs(id,model_id,dataset_snapshot_id,attempt,status) values ('managed','m','snapshot',1,'paused')",
        "insert into training_attempts(run_id,attempt,worker_id,started_at,finished_at,outcome) values ('managed',1,'worker',now(),now(),'paused')",
        "insert into training_epochs(run_id,attempt,epoch,fitness,recorded_at) values ('managed',1,1,0.8,now()),('managed',2,1,0.5,now())",
        `insert into api_keys (id,config_id,key,reference_id,permissions,created_at,updated_at)
         select id,'default','hash-'||id,'owner',p,now(),now() from (values
           ('experiment','{"experiments":["access"],"annotation":["access"]}'),
           ('transfer','{"transfer":["access"]}'),
           ('both','{"experiments":["access"],"transfer":["access"],"custom":["read"]}'),
           ('annotation','{"annotation":["access"]}'), ('none',null)
         ) as old(id,p)`,
        "insert into oauth_resources(id,identifier,name) values ('old','https://lab.example/api/annotation/mcp','Annotation')",
        "insert into oauth_clients(id,client_id,scopes,redirect_uris) values ('c','client',null,array[]::text[])",
        "insert into oauth_client_resources(id,client_id,resource_id) values ('link','client','https://lab.example/api/annotation/mcp')",
        "insert into oauth_consents(id,client_id,user_id,scopes,resources,created_at,updated_at) values ('grant','client','owner',array['offline_access'],array['https://lab.example/api/annotation/mcp'],now(),now())",
        "insert into oauth_refresh_tokens(id,token,client_id,user_id,scopes,resources,created_at,expires_at) values ('refresh','refresh-hash','client','owner',array['offline_access'],array['https://lab.example/api/annotation/mcp'],now(),now()+interval '1 day')",
        "insert into oauth_access_tokens(id,token,client_id,user_id,scopes,resources,created_at,expires_at) values ('access','access-hash','client','owner',array['profile'],array['https://lab.example/api/experiments/mcp'],now(),now()+interval '1 hour')",
      ]) {
        await run(statement);
      }
    }

    for (const statement of (
      await Bun.file(`drizzle/${unified}.sql`).text()
    ).split("--> statement-breakpoint")) {
      if (statement.trim()) await run(statement);
    }
    const before =
      populated &&
      (await db.transaction(async (tx) => {
        // Expose 0021's observation binding, counted classes and unclear membership to the
        // production reader. There is no pin, archive or framing state in 0021.
        await tx.execute(sql`create temp view experiments as select e.*,
        o.model_id, null::text as pinned_version_id, null::timestamptz as archived_at, null::uuid as archived_release_id,
        o.counted_classes as numerator_classes, 'measured_day'::text as baseline_mode,
        o.counted_classes as denominator_classes, null::integer as default_initial_count,
        false as sync_samples
        from public.experiments e join public.experiment_observations o on o.experiment_id=e.id`);
        await tx.execute(sql`create temp view models as select m.*, m.counted_classes as numerator_classes,
        m.counted_classes as denominator_classes from public.models m`);
        await tx.execute(
          sql`create temp view experiment_units as select u.*, null::integer as initial_count from public.experiment_units u`,
        );
        await tx.execute(sql`create temp view images as select i.*,
        exists(select from public.unclear_images u where u.image_id=i.id) as unclear,
        null::jsonb as dish_override, null::text as dish_framing_digest from public.images i`);
        await tx.execute(
          sql`create temp view model_versions as select v.*, null::timestamptz as retired_at from public.model_versions v`,
        );
        await tx.execute(
          sql`create temp view annotation_heads as select image_id, model_id, revision_id, complete, document, tally from public.annotations`,
        );
        for (const table of ["inference_outcomes", "inference_attempts"])
          await tx.execute(
            sql.raw(
              `create temp view ${table} as select r.*, 'full'::text as framing_digest from public.${table} r`,
            ),
          );
        await tx.execute(
          sql`create temp view experiment_culture_events as select e.*, null::text as recorded_by from public.experiment_culture_events e`,
        );
        await tx.execute(
          sql`create temp view manual_reading_heads as select experiment_id, unit_id, observation_id, gen_random_uuid() as revision_id, tally, recorded_at, null::text as recorded_by from public.experiment_manual_readings`,
        );
        await tx.execute(
          sql`create temp view experiment_manual_reading_revisions as select revision_id as id, 1 as sequence,
            experiment_id, unit_id, observation_id from pg_temp.manual_reading_heads`,
        );
        const reading = await historicalReading(exp, tx);
        await tx.execute(
          sql`drop view pg_temp.experiments, pg_temp.models, pg_temp.experiment_units, pg_temp.images, pg_temp.model_versions,
            pg_temp.annotation_heads, pg_temp.inference_outcomes, pg_temp.inference_attempts,
            pg_temp.experiment_culture_events, pg_temp.experiment_manual_reading_revisions, pg_temp.manual_reading_heads`,
        );
        expect(reading.reading).toMatchObject({
          source: "detection",
          count: 1,
        });
        const sheet = reading.workbook.sheets[0]!;
        expect(sheet.rows[sheet.stickyRows]!.at(-2)).toEqual({
          kind: "count",
          count: 1,
        });
        return reading;
      }));
    await db.transaction((tx) =>
      applyConvergence((s) => tx.execute(sql.raw(s))),
    );

    // Exercise the populated 0022 boundary before using current application readers.
    const legacyVersions = await db.execute(
      sql`select id, created_at, artifact is null as retired from model_versions order by id`,
    );
    for (const { tag } of journal.entries.filter(
      ({ tag }) => tag > MIGRATION,
    )) {
      const migration = await Bun.file(`drizzle/${tag}.sql`).text();
      await db.transaction(async (tx) => {
        for (const statement of migration.split("--> statement-breakpoint"))
          if (statement.trim()) await tx.execute(sql.raw(statement));
      });
    }
    expect(
      await db.execute(
        sql`select id, created_at, retired_at is not null as retired from model_versions order by id`,
      ),
    ).toEqual(legacyVersions);
    const indexes = await db
      .select({
        name: sql<string>`indexname`,
        definition: sql<string>`indexdef`,
      })
      .from(sql`pg_indexes`)
      .where(sql`schemaname = 'public'`);
    const definitions = new Map(
      indexes.map((index) => [index.name, index.definition]),
    );
    for (const [index, columns] of Object.entries({
      changesets_model_frozen_created_idx: "model_id, frozen, created_at",
      changeset_images_image_idx: "image_id",
      changeset_ops_changeset_idx: "changeset_id",
      changeset_ops_revision_idx: "applied_revision_id",
      annotations_model_idx: "model_id",
      annotation_revisions_model_idx: "model_id",
      annotation_revisions_changeset_idx: "changeset_id",
      training_jobs_worker_idx: "worker_id",
      model_uploads_expiry_idx: "expires_at",
      model_versions_weights_idx: "weights_key",
    }))
      expect(definitions.get(index)).toContain(`(${columns})`);
    const wrong = await db
      .select({ id: modelVersionsCheck.id })
      .from(modelVersionsCheck)
      .where(sql`artifact is null and retired_at is distinct from created_at`);
    expect(wrong).toHaveLength(0);
    const { installBuiltinModels, toModelVersion } =
      await import("../src/server/models/registry");
    await installBuiltinModels(db);
    const {
      annotationPreviews,
      annotationRevisions,
      annotationRuns,
      annotationTasks,
      apiKeys,
      experiments,
      images,
      inferenceOutcomes,
      inferenceTasks,
      modelSamples,
      modelVersions,
      models,
      oauthAccessTokens,
      oauthClientResources,
      oauthClients,
      oauthConsents,
      oauthRefreshTokens,
      photoInbox,
      trainingEpochs,
      trainingJobs,
      trainingRecordTrainImages,
      trainingRecords,
    } = await import("../src/server/infra/db/schema");

    const allModels = await db.select().from(models);
    expect(
      allModels.find((m) => m.id === "seed-detector")?.currentVersionId,
    ).toBeNull();
    const versions = await db.select().from(modelVersions);
    if (!before) {
      expect(versions).toEqual([]);
      return;
    }

    // Inbox, unclear, splits, and scope label
    const inbox = await db.select().from(photoInbox);
    expect(inbox.map((row) => row.filename).sort()).toEqual([
      "earliest.jpg",
      "other.jpg",
    ]);
    const sampleRows = await db.select().from(modelSamples);
    const imageRows = await db.select().from(images);
    expect(
      imageRows
        .map((row) => ({ id: row.id, unclear: row.unclear }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual([
      { id: image, unclear: true },
      { id: other, unclear: false },
    ]);
    expect(
      sampleRows
        .map((row) => ({ id: row.imageId, split: row.split }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ).toEqual([
      { id: image, split: "train" },
      { id: other, split: "train" },
    ]);
    expect((await db.select().from(trainingJobs))[0]?.scopeLabel).toBe(
      "Spring",
    );

    // Revisions, runs, and previews
    const revs = await db.select().from(annotationRevisions);
    expect(revs).toMatchObject([
      { id: revision, actor: "system", source: "human" },
    ]);
    const runs = await db.select().from(annotationRuns);
    const normalizedChangeset = z.uuid().parse(revs[0]!.changesetId);
    expect(normalizedChangeset).not.toBe(oldChangeset);
    expect(runs.find((r) => r.id === finishedRun)?.changesetId).toBe(
      normalizedChangeset,
    );
    for (const row of runs) expect(z.uuid().parse(row.id)).toBe(row.id);
    const migrated = runs.find(
      (r) => r.status === "succeeded" && r.id !== finishedRun,
    )!;
    const changeset = await changesetDetail(
      z.uuid().parse(migrated.changesetId),
      db,
    );
    const opId = z.uuid().parse(changeset.ops[0]!.id);
    expect(changeset.images[0]?.imageId).toBe(other);
    const activeRun = runs.find((r) => r.status === "running")!;
    expect(activeRun.definition).toMatchObject({
      baseRevisionId: revision,
      inputUncertainIds: [],
      config: { instructions: "Box every seed", halo: 4 },
    });
    expect(activeRun.definition.config).not.toHaveProperty("rules");
    expect(
      (await db.select().from(annotationPreviews)).map((p) => p.taskId),
    ).toEqual(["active"]);
    expect(await db.select().from(annotationTasks)).toHaveLength(2);

    expect((await db.select().from(annotationPreviews))[0]?.runId).toBe(
      activeRun.id,
    );

    // Retired traditional-v1, YOLO provenance, epochs, and future split lock
    expect(allModels.find((m) => m.id === "m")?.currentVersionId).toBe("yolo");
    const retired = versions.find((v) => v.id === "traditional-v1")!;
    expect(retired).toMatchObject({
      artifact: null,
      weightsKey: null,
      trainingRecordId: null,
    });
    expect(modelVersionSchema.parse(toModelVersion(retired)).source.kind).toBe(
      "retired",
    );
    expect(await db.select().from(experiments)).toMatchObject([
      {
        id: exp,
        modelId: "m",
        pinnedVersionId: "traditional-v1",
        archivedAt: null,
      },
    ]);
    expect(
      (await db.select().from(inferenceTasks)).map((t) => t.status).sort(),
    ).toEqual(["failed", "succeeded"]);
    expect(await historicalReading(exp, db)).toEqual(before);
    expect(await versionOptions("m", db)).toEqual([{ id: "yolo" }]);
    await setExperimentVersionPin(
      { experiment: exp, versionId: "traditional-v1" },
      db,
    );
    await setExperimentVersionPin({ experiment: exp, versionId: null }, db);
    await expect(
      setExperimentVersionPin(
        { experiment: exp, versionId: "traditional-v1" },
        db,
      ),
    ).rejects.toThrow(/retired/);
    const decision = await db.transaction((tx) =>
      decideImageSuggestions(
        { modelId: "m", digest: other },
        "owner",
        {
          ids: [opId],
          kind: "reject",
          scope: "focused",
          expectedRevisionId: null,
        },
        tx,
      ),
    );
    expect(decision).toMatchObject({ skippedCount: 0, remaining: 0 });
    const [reading] = await db.select().from(inferenceOutcomes);
    expect(detectionResultSchema.parse(reading!.document)).toEqual(outcome);
    expect(reading!.tally).toEqual({ seed: 1 });

    const yolo = versions.find((v) => v.id === "yolo")!;
    expect(toModelVersion(yolo).artifact?.inference.area).toBe("image");
    expect(yolo).toMatchObject({
      weightsKey: "existing/object-key",
      selectedEpoch: 1,
      artifact: { digest, legacyDigest: true },
    });
    const records = await db.select().from(trainingRecords);
    expect(records.find((r) => r.id === yolo.trainingRecordId)).toMatchObject({
      kind: "offline",
      trainMembershipKnown: true,
      recipe,
    });
    expect(records.find((r) => r.id === "managed")).toMatchObject({
      kind: "managed",
      snapshotId: "snapshot",
      trainMembershipKnown: true,
      recipe,
    });
    expect(
      await db
        .select()
        .from(trainingRecordTrainImages)
        .orderBy(trainingRecordTrainImages.imageId),
    ).toEqual([
      { recordId: yolo.trainingRecordId!, modelId: "m", imageId: other },
      { recordId: yolo.trainingRecordId!, modelId: "m", imageId: future },
    ]);
    await expect(
      run(
        `insert into training_jobs(id,model_id,attempt,status) values ('${yolo.trainingRecordId}','m',0,'queued')`,
      ),
    ).rejects.toMatchObject({
      cause: {
        code: "23503",
        message: expect.stringContaining("training_jobs_record_fk"),
      },
    });
    await expect(
      run(
        `update model_versions set source='{"kind":"training_run"}', training_attempt=1 where id='yolo'`,
      ),
    ).rejects.toMatchObject({
      cause: {
        code: "23514",
        message: expect.stringContaining("model_versions_source_check"),
      },
    });
    expect(await db.select().from(trainingEpochs)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ runId: "managed", attempt: 1, fitness: 0.8 }),
        expect.objectContaining({ runId: "managed", attempt: 2, fitness: 0.5 }),
      ]),
    );
    await expect(
      run(
        "update training_jobs set status='succeeded',model_version_id='yolo' where id='managed'",
      ),
    ).rejects.toThrow();
    await expect(
      run("update models set current_version_id='traditional-v1' where id='m'"),
    ).rejects.toThrow();
    await run(
      `insert into images(id,width,height,bytes,received_at) values ('${future}',10,10,1,now())`,
    );
    await addModelSamples(
      { model: "m", images: [{ digest: future, filename: "later.jpg" }] },
      db,
    );
    await expect(
      setSampleSplit({ model: "m", digest: future, split: "val" }, db),
    ).rejects.toThrow(/training/);

    // Scoped API keys & unified /api/mcp OAuth grants
    const keys = await db.select().from(apiKeys);
    expect(
      Object.fromEntries(
        keys.map((row) => [
          row.id,
          row.permissions ? JSON.parse(row.permissions) : null,
        ]),
      ),
    ).toEqual({
      experiment: {
        experiments: ["access"],
        annotation: ["access"],
        models: ["access"],
      },
      transfer: { models: ["access"] },
      both: { models: ["access"], experiments: ["access"], custom: ["read"] },
      annotation: { annotation: ["access"] },
      none: null,
    });
    expect(keys.every((row) => row.key === `hash-${row.id}`)).toBe(true);
    const [grant] = await db.select().from(oauthConsents);
    expect(grant?.resources).toEqual(["https://lab.example/api/mcp"]);
    expect([...(grant!.scopes ?? [])].sort()).toEqual([
      "annotation",
      "offline_access",
    ]);
    const [client] = await db.select().from(oauthClients);
    expect([...(client!.scopes ?? [])].sort()).toEqual([
      "annotation",
      "email",
      "offline_access",
      "openid",
      "profile",
    ]);
    const [refresh] = await db.select().from(oauthRefreshTokens);
    expect(refresh?.resources).toEqual(["https://lab.example/api/mcp"]);
    expect([...(refresh!.scopes ?? [])].sort()).toEqual([
      "annotation",
      "offline_access",
    ]);
    const [access] = await db.select().from(oauthAccessTokens);
    expect(access?.resources).toEqual(["https://lab.example/api/mcp"]);
    expect([...(access!.scopes ?? [])].sort()).toEqual([
      "experiments",
      "models",
      "profile",
    ]);
    expect(
      (await db.select().from(oauthClientResources)).filter(
        (r) => r.resourceId === "https://lab.example/api/mcp",
      ),
    ).toHaveLength(1);
  } finally {
    await connection.close();
  }
}

for (const populated of [false, true]) {
  const condition = populated
    ? "a populated 0021 database"
    : "a fresh database";
  test(`current migrations upgrade ${condition} in PGlite`, () =>
    verifyFullUpgrade("pglite://", populated));
  const url =
    process.env.TEST_DATABASE_URL ?? process.env.SEEDBUDDY_TEST_DATABASE_URL;
  test.skipIf(!url)(
    `current migrations upgrade ${condition} in PostgreSQL`,
    async () => {
      const name = `convergence_${crypto.randomUUID().replaceAll("-", "")}`;
      const admin = postgres(url!, { max: 1, onnotice: () => {} });
      try {
        await admin`create database ${admin(name)}`;
        try {
          const target = new URL(url!);
          target.pathname = `/${name}`;
          await verifyFullUpgrade(target.href, populated);
        } finally {
          await admin`drop database ${admin(name)}`;
        }
      } finally {
        await admin.end();
      }
    },
  );
}
