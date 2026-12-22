import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";

import journal from "../drizzle/meta/_journal.json";

const MIGRATION = "0027_worker_session_leases";
const MODEL = "m";
const VERSION = "v";
const digest = (character: string) => character.repeat(64);

async function before0027() {
  const db = new PGlite();
  for (const { tag } of journal.entries)
    if (tag < MIGRATION)
      await db.exec(await Bun.file(`drizzle/${tag}.sql`).text());
  await db.exec(`
    insert into models(id,name,classes,counted_classes,area,annotation)
      values('${MODEL}','Model','["seed"]','["seed"]','image','{}');
    insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
      values('record','${MODEL}',now(),'{}','offline','{}',false);
    insert into model_versions(id,model_id,created_at,source,classes,artifact,weights_key,training_record_id)
      values('${VERSION}','${MODEL}',now(),'{"kind":"import"}','["seed"]',
        '{"kind":"ultralytics","digest":"${digest("b")}","weights":{"digest":"${digest("c")}","bytes":1},"inference":{"area":"image"}}','weights','record');
    insert into training_snapshots(id,model_id,classes,area,created_at)
      values('snapshot','${MODEL}','["seed"]','image',now());
  `);
  return db;
}

async function addWorker(db: PGlite, id: string, seen: string) {
  await db.query(
    "insert into workers(id,token_hash,enrolled_at) values($1,$1,now())",
    [id],
  );
  await db.query(
    `insert into worker_sessions(worker_id,session_id,started_at,runtime,last_seen_at)
     values($1,'session-' || $1,now(),'{}',$2)`,
    [id, seen],
  );
}

async function addAttempt(
  db: PGlite,
  image: string,
  worker: string,
  leaseExpiresAt: string,
  session = `session-${worker}`,
) {
  await db.query(
    "insert into images(id,width,height,bytes,received_at) values($1,1,1,1,now())",
    [image],
  );
  await db.query(
    `insert into inference_tasks(image_id,model_version_id,status,attempt,attempts_in_cycle,created_at,available_at)
     values($1,$2,'running',2,1,now(),now())`,
    [image, VERSION],
  );
  await db.query(
    `insert into inference_attempts(image_id,model_version_id,attempt,worker_id,session_id,framing_digest,started_at,deadline_at,lease_expires_at,status)
     values($1,$2,2,$3,$4,'full','2020-01-01','2100-01-02',$5,'running')`,
    [image, VERSION, worker, session, leaseExpiresAt],
  );
}

async function addRun(
  db: PGlite,
  id: string,
  state: { worker: string; leaseExpiresAt: string } | null,
) {
  const model = `model-${id}`;
  await db.query(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,$1,'["seed"]','["seed"]','image','{}')`,
    [model],
  );
  await db.query(
    `insert into training_snapshots(id,model_id,classes,area,created_at)
     values($1,$2,'["seed"]','image',now())`,
    [`snapshot-${id}`, model],
  );
  await db.query(
    `insert into training_records(id,model_id,created_at,recipe,kind,snapshot_id,train_membership_known)
     values($1,$2,now(),'{}','managed',$3,true)`,
    [id, model, `snapshot-${id}`],
  );
  await db.query(
    `insert into training_jobs(id,model_id,attempt,status,worker_id,session_id,lease_expires_at,phase,progress,last_progress_at)
     values($1,$2,3,$3,$4,$5,$6,$7,$8,'2026-01-01')`,
    [
      id,
      model,
      state ? "running" : "queued",
      state?.worker ?? null,
      state ? `session-${state.worker}` : null,
      state?.leaseExpiresAt ?? null,
      state ? "training" : null,
      state ? 0.5 : null,
    ],
  );
}

test("0027 moves live leases onto worker sessions and leaves lapsed work unheld", async () => {
  const db = await before0027();
  try {
    const live = "2100-01-01";
    const lapsed = "2020-01-02";
    for (const id of ["reader", "trainer", "stale", "restarted", "idle"])
      await addWorker(db, id, "2026-01-01T00:00:00Z");
    await addAttempt(db, digest("1"), "reader", live);
    await addAttempt(db, digest("2"), "restarted", live, "an-older-session");
    await addAttempt(db, digest("3"), "removed", live);
    // Its attempt lapsed, and the worker went on to train.
    await addAttempt(db, digest("4"), "trainer", lapsed);
    await addRun(db, "live-run", { worker: "trainer", leaseExpiresAt: live });
    await addRun(db, "lapsed-run", { worker: "stale", leaseExpiresAt: lapsed });
    await addRun(db, "queued-run", null);

    for (const statement of (
      await Bun.file(`drizzle/${MIGRATION}.sql`).text()
    ).split("--> statement-breakpoint"))
      if (statement.trim()) await db.exec(statement);

    const sessions = await db.query(
      `select worker_id, slot, lease_expires_at = last_seen_at + interval '180 seconds' as leased
       from worker_sessions order by worker_id`,
    );
    expect(sessions.rows).toEqual([
      { worker_id: "idle", slot: null, leased: true },
      {
        worker_id: "reader",
        slot: {
          kind: "inference",
          versionId: VERSION,
          digest: digest("1"),
          attempt: 2,
        },
        leased: true,
      },
      { worker_id: "restarted", slot: null, leased: true },
      { worker_id: "stale", slot: null, leased: true },
      {
        worker_id: "trainer",
        slot: { kind: "training", runId: "live-run", attempt: 3 },
        leased: true,
      },
    ]);

    // Tasks and runs keep their state and their own clocks; only the lease moved.
    expect(
      (
        await db.query(
          "select count(*)::int as n from inference_attempts where status='running' and deadline_at='2100-01-02'",
        )
      ).rows,
    ).toEqual([{ n: 4 }]);
    expect(
      (
        await db.query(
          "select id, status, worker_id, last_progress_at = '2026-01-01' as progressed from training_jobs order by id",
        )
      ).rows,
    ).toEqual([
      {
        id: "lapsed-run",
        status: "running",
        worker_id: "stale",
        progressed: true,
      },
      {
        id: "live-run",
        status: "running",
        worker_id: "trainer",
        progressed: true,
      },
      {
        id: "queued-run",
        status: "queued",
        worker_id: null,
        progressed: true,
      },
    ]);
    expect(
      (
        await db.query(
          `select table_name from information_schema.columns
           where column_name='lease_expires_at' and table_schema='public'`,
        )
      ).rows,
    ).toEqual([{ table_name: "worker_sessions" }]);

    const fill = (slot: string) =>
      db.query("update worker_sessions set slot=$1 where worker_id='idle'", [
        slot,
      ]);
    for (const slot of [
      "null",
      "{}",
      '{"kind":"training","runId":"r"}',
      '{"kind":"training","attempt":1}',
      '{"kind":"inference","versionId":"v","digest":"short","attempt":1}',
      '{"kind":"annotation","runId":"r","attempt":1}',
    ])
      await expect(fill(slot)).rejects.toThrow(/worker_sessions_slot_check/);
    await fill('{"kind":"training","runId":"r","attempt":1}');
  } finally {
    await db.close();
  }
});
