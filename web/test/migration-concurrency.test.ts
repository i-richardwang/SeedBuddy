import { expect } from "bun:test";
import postgres from "postgres";

import journal from "../drizzle/meta/_journal.json";
import { DEFAULT_MODEL_ANNOTATION } from "../src/domain/models/schema";
import { upgradeLegacyResults } from "../src/server/experiments/public";
import { connect } from "../src/server/infra/db/connection";
import { prepareDatabase } from "../src/server/models/bootstrap";
import {
  contendedTest,
  testDatabaseUrl,
} from "../src/server/testing/contention";

async function withTempDatabase(
  run: (databaseUrl: string) => Promise<void>,
): Promise<void> {
  const server = testDatabaseUrl!;
  const name = `migrate_lock_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = postgres(server, { max: 1, onnotice: () => {} });
  await admin`create database ${admin(name)}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  try {
    await run(url.href);
  } finally {
    await admin`drop database ${admin(name)}`;
    await admin.end();
  }
}

contendedTest(
  "concurrent PostgreSQL startups serialize initial migration and builtin seeding",
  async () => {
    await withTempDatabase(async (databaseUrl) => {
      const connections = await Promise.all([
        connect(databaseUrl),
        connect(databaseUrl),
        connect(databaseUrl),
      ]);
      try {
        await Promise.all(connections.map((c) => prepareDatabase(c)));
        const inspector = postgres(databaseUrl, { max: 1, onnotice: () => {} });
        try {
          const [applied] = await inspector<{ count: number }[]>`
            select count(*)::int as count from drizzle.__drizzle_migrations
          `;
          expect(applied?.count).toBe(journal.entries.length);
          const builtins = await inspector<{ id: string }[]>`
            select id from models where id = 'seed-detector'
          `;
          expect([...builtins]).toEqual([{ id: "seed-detector" }]);
        } finally {
          await inspector.end();
        }
      } finally {
        await Promise.all(connections.map((c) => c.close()));
      }
    });
  },
);

contendedTest(
  "concurrent PostgreSQL startups serialize a Drizzle upgrade transaction from 0024 to the latest",
  async () => {
    await withTempDatabase(async (databaseUrl) => {
      const setup = postgres(databaseUrl, { max: 1, onnotice: () => {} });
      const digest = "1".repeat(64);
      const batch = crypto.randomUUID();
      const opId = crypto.randomUUID();
      const revId = crypto.randomUUID();
      const expId = crypto.randomUUID();
      const treatmentId = crypto.randomUUID();
      const obsId = crypto.randomUUID();
      const unitId = crypto.randomUUID();
      try {
        await setup.unsafe("create schema if not exists drizzle");
        await setup.unsafe(`
          create table if not exists drizzle.__drizzle_migrations (
            id serial primary key,
            hash text not null,
            created_at bigint
          )
        `);
        const pre0025 = journal.entries.filter(
          (entry) => entry.tag < "0025_immutable_evidence_and_pins",
        );
        for (const entry of pre0025) {
          const sql = await Bun.file(`drizzle/${entry.tag}.sql`).text();
          await setup.unsafe(sql);
          await setup`
            insert into drizzle.__drizzle_migrations(hash, created_at)
            values(${entry.tag}, ${entry.when})
          `;
        }
        // Seed representative pre-0025 rows exercised by 0025 to 0028 in one transaction.
        await setup.unsafe(`
          insert into models(id,name,classes,counted_classes,area,annotation)
            values('m','Model','["seed"]','["seed"]','dish','${JSON.stringify(DEFAULT_MODEL_ANNOTATION)}');
          insert into images(id,width,height,bytes,received_at,dish_analysis,dish_analysis_attempted_at)
            values('${digest}',1000,1000,1,now(),
              '{"recipe":"e1f614dbf29c61d8d11e925cb9c205a0954f90dcb547337aa49e05175268e783","circle":{"x":500,"y":500,"radius":400}}'::jsonb,
              '2026-01-01T00:00:00Z');
          insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
            values('rec','m',now(),'{}','offline','{}',false);
          insert into model_versions(id,model_id,created_at,source,classes,artifact,weights_key,training_record_id)
            values('v-dish','m',now(),'{"kind":"import"}'::jsonb,'["seed"]'::jsonb,
              '{"kind":"ultralytics","digest":"${"b".repeat(64)}","weights":{"digest":"${"c".repeat(64)}","bytes":1},"inference":{"area":"dish"}}'::jsonb,
              'weights-v','rec');
          insert into inference_outcomes(image_id,model_version_id,document,recorded_at)
            values('${digest}','v-dish',
              '{"image":{"digest":"${digest}","width":1000,"height":1000},"producer":{"modelVersionId":"v-dish"},"instances":[{"id":"0","class":"seed","bbox":{"x":1,"y":1,"width":10,"height":10}}]}'::jsonb,
              '2026-01-02T00:00:00Z');
          insert into annotation_changesets(id,model_id,title,actor,frozen,created_at)
            values('${batch}','m','Legacy','agent',true,now());
          insert into annotation_changeset_images(changeset_id,image_id)
            values('${batch}','${digest}');
          insert into annotation_revisions(id,image_id,model_id,actor,source,changeset_id,before_complete,complete,ops,delta,created_at)
            values('${revId}','${digest}','m','alice','human','${batch}',false,true,'[]'::jsonb,'{"before":[],"after":[]}'::jsonb,now());
          insert into annotations(image_id,model_id,revision_id,complete,document,updated_at)
            values('${digest}','m','${revId}',true,
              '{"schemaVersion":1,"image":{"digest":"${digest}","width":1000,"height":1000},"instances":[]}'::jsonb,now());
          insert into annotation_changeset_ops(id,changeset_id,image_id,op,delta,status,applied_revision_id,applied_delta)
            values('${opId}','${batch}','${digest}','{"type":"flag","point":{"x":1,"y":1}}'::jsonb,'{"before":[],"after":[]}'::jsonb,'applied','${revId}','{"before":[],"after":[]}'::jsonb);
          insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,archived_at,pinned_version_id)
            values('${expId}','Archived','','','','','2026-01-01',now(),'m','2026-02-01T00:00:00Z','v-dish');
          insert into experiment_treatments(experiment_id,id,name,note,position)
            values('${expId}','${treatmentId}','T','',1);
          insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at,counted_classes)
            values('${expId}','${obsId}','2026-01-01','2026-01-08','',now(),'["seed"]'::jsonb);
          insert into experiment_units(experiment_id,id,code,treatment_id)
            values('${expId}','${unitId}','T-1','${treatmentId}');
          insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename)
            values('${expId}','${crypto.randomUUID()}','${unitId}','${obsId}','${digest}','p.jpg');
          insert into workers(id,token_hash,enrolled_at) values('w','w',now());
          insert into worker_sessions(worker_id,session_id,started_at,runtime,last_seen_at)
            values('w','s1',now(),'{}'::jsonb,'2026-01-01T00:00:00Z');
        `);
      } finally {
        await setup.end();
      }

      const connections = await Promise.all([
        connect(databaseUrl),
        connect(databaseUrl),
        connect(databaseUrl),
      ]);
      try {
        await Promise.all(
          connections.map((c) => prepareDatabase(c, [upgradeLegacyResults])),
        );
        const verify = postgres(databaseUrl, { max: 1, onnotice: () => {} });
        try {
          const [applied] = await verify<{ count: number }[]>`
            select count(*)::int as count from drizzle.__drizzle_migrations
          `;
          expect(applied?.count).toBe(journal.entries.length);
          const [outcome] = await verify<{ framing_digest: string }[]>`
            select framing_digest from inference_outcomes where image_id = ${digest}
          `;
          expect(outcome).toEqual({ framing_digest: "legacy" });
          const [op] = await verify<{ decided_by: string }[]>`
            select decided_by from annotation_changeset_ops where id = ${opId}
          `;
          expect(op).toEqual({ decided_by: "alice" });
          // Of the servers that started together, one turned the pin into the archived result.
          const kept = await verify<Record<string, unknown>[]>`
            select r.version, r.kind, i.detection_tally, i.annotation_revision_id
            from experiments e
            join experiment_result_releases r on r.experiment_id = e.id
            join experiment_result_release_images i on i.release_id = r.id
            where e.id = ${expId} and e.archived_release_id = r.id
          `;
          expect([...kept]).toEqual([
            {
              version: 1,
              kind: "upgraded",
              detection_tally: { seed: 1 },
              annotation_revision_id: revId,
            },
          ]);
          const [left] = await verify<Record<string, unknown>[]>`
            select (select count(*)::int from legacy_archived_image_pins) as pins,
              (select count(*)::int from experiment_observations where legacy_counted_classes is not null) as days
          `;
          expect(left).toEqual({ pins: 0, days: 0 });
          const [session] = await verify<{ leased: boolean; slot: unknown }[]>`
            select lease_expires_at = last_seen_at + interval '180 seconds' as leased, slot
            from worker_sessions where worker_id = 'w'
          `;
          expect(session).toEqual({ leased: true, slot: null });
          const [measurement] = await verify<Record<string, unknown>[]>`
            select baseline_mode, numerator_classes, denominator_classes, default_initial_count
            from experiments where id = ${expId}
          `;
          expect(measurement).toEqual({
            baseline_mode: "measured_day",
            numerator_classes: ["seed"],
            denominator_classes: ["seed"],
            default_initial_count: null,
          });
        } finally {
          await verify.end();
        }
      } finally {
        await Promise.all(connections.map((c) => c.close()));
      }
    });
  },
);
