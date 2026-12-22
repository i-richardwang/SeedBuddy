import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";

import journal from "../drizzle/meta/_journal.json";
import {
  dishCoverage,
  framingDigest,
  type ImageCoverage,
} from "../src/domain/images/coverage";

const MIGRATION = "0025_immutable_evidence_and_pins";
const MODEL = "m";
const EDGE = 1000;
const digests = {
  manual: "1".repeat(64),
  analyzed: "2".repeat(64),
  tiny: "3".repeat(64),
  whole: "4".repeat(64),
  unframed: "5".repeat(64),
  reanalyzed: "6".repeat(64),
};
const RECIPE = "a".repeat(64);
const box = (id: string, x: number, name = "seed") => ({
  id,
  class: name,
  bbox: { x, y: 0.5, width: 10, height: 10 },
});
type Box = ReturnType<typeof box>;
const annotated = (digest: string, instances: Box[]) => ({
  schemaVersion: 1,
  image: { digest, width: EDGE, height: EDGE },
  instances,
});

async function apply(db: PGlite, tag: string) {
  for (const statement of (await Bun.file(`drizzle/${tag}.sql`).text()).split(
    "--> statement-breakpoint",
  ))
    if (statement.trim()) await db.exec(statement);
}

async function rows<T>(db: PGlite, query: string, values: unknown[] = []) {
  return (await db.query<T>(query, values)).rows;
}

async function before0025() {
  const db = new PGlite();
  for (const { tag } of journal.entries)
    if (tag < MIGRATION)
      await db.exec(await Bun.file(`drizzle/${tag}.sql`).text());
  await db.query(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,'Model','["seed","root"]','["seed"]','dish','{}')`,
    [MODEL],
  );
  for (const digest of Object.values(digests))
    await db.query(
      "insert into images(id,width,height,bytes,received_at) values($1,$2,$2,1,now())",
      [digest, EDGE],
    );
  return db;
}

async function addVersion(db: PGlite, id: string, area: "dish" | "image") {
  await db.query(
    `insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
     values($1,$2,now(),'{}','offline','{}',false)`,
    [`record-${id}`, MODEL],
  );
  await db.query(
    `insert into model_versions(id,model_id,created_at,source,classes,artifact,weights_key,training_record_id)
     values($1,$2,now(),'{"kind":"import"}','["seed","root"]',$3,$4,$5)`,
    [
      id,
      MODEL,
      {
        kind: "ultralytics",
        digest: "b".repeat(64),
        weights: { digest: "c".repeat(64), bytes: 1 },
        inference: { area },
      },
      `weights-${id}`,
      `record-${id}`,
    ],
  );
}

const detection = (digest: string, version: string, count: number) => ({
  image: { digest, width: EDGE, height: EDGE },
  producer: { modelVersionId: version },
  instances: Array.from({ length: count }, (_, i) => box(String(i), i)),
});

async function addOutcome(
  db: PGlite,
  digest: string,
  version: string,
  count = 1,
) {
  await db.query(
    "insert into inference_outcomes(image_id,model_version_id,document,recorded_at) values($1,$2,$3,'2026-01-02')",
    [digest, version, detection(digest, version, count)],
  );
}

async function addRevision(
  db: PGlite,
  digest: string,
  before: Box[],
  after: Box[],
  complete: boolean,
) {
  const id = crypto.randomUUID();
  await db.query(
    `insert into annotation_revisions(id,image_id,model_id,actor,source,before_complete,complete,ops,delta,created_at)
     values($1,$2,$3,'reviewer','human',false,$4,'[]',$5,'2026-01-01')`,
    [id, digest, MODEL, complete, { before, after }],
  );
  return id;
}

async function addHead(
  db: PGlite,
  digest: string,
  revision: string,
  instances: Box[],
  complete: boolean,
) {
  await db.query(
    "insert into annotations(image_id,model_id,document,complete,revision_id,updated_at) values($1,$2,$3,$4,$5,now())",
    [digest, MODEL, annotated(digest, instances), complete, revision],
  );
}

test("0025 rebuilds the document of every revision and points heads at them", async () => {
  const db = await before0025();
  try {
    const digest = digests.manual;
    const steps: Array<{ before: Box[]; after: Box[]; expected: Box[] }> = [
      {
        before: [],
        after: [box("a", 1), box("b", 2), box("c", 3)],
        expected: [box("a", 1), box("b", 2), box("c", 3)],
      },
      {
        before: [box("a", 1), box("b", 2)],
        after: [box("a", 1, "root"), box("d", 4.25)],
        expected: [box("a", 1, "root"), box("c", 3), box("d", 4.25)],
      },
      {
        before: [box("c", 3)],
        after: [],
        expected: [box("a", 1, "root"), box("d", 4.25)],
      },
    ];
    const ids = [];
    for (const [index, step] of steps.entries())
      ids.push(
        await addRevision(db, digest, step.before, step.after, index > 0),
      );
    const final = steps.at(-1)!.expected;
    await addHead(db, digest, ids[2]!, final, true);
    // A second subject whose revisions interleave must replay from nothing.
    const other = await addRevision(
      db,
      digests.whole,
      [],
      [box("a", 9)],
      false,
    );
    await addHead(db, digests.whole, other, [box("a", 9)], false);
    const [previous] = await rows(
      db,
      "select document, tally from annotations where image_id=$1",
      [digest],
    );

    // One snapshot took a stored revision, the other a document no revision holds.
    const foreign = annotated(digests.whole, [box("z", 5)]);
    await db.exec(
      `insert into training_snapshots(id,model_id,created_at,area,classes) values('s','${MODEL}',now(),'image','["seed"]')`,
    );
    for (const [image, document] of [
      [digest, annotated(digest, steps[1]!.expected)],
      [digests.whole, foreign],
    ] as const)
      await db.query(
        "insert into training_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values('s',$1,$2,'train',$3)",
        [MODEL, image, document],
      );

    await apply(db, MIGRATION);

    expect(
      await rows(
        db,
        "select id, document, tally from annotation_revisions where image_id=$1 order by sequence",
        [digest],
      ),
    ).toEqual([
      {
        id: ids[0],
        document: annotated(digest, steps[0]!.expected),
        tally: { seed: 3 },
      },
      {
        id: ids[1],
        document: annotated(digest, steps[1]!.expected),
        tally: { root: 1, seed: 2 },
      },
      {
        id: ids[2],
        document: annotated(digest, final),
        tally: { root: 1, seed: 1 },
      },
    ]);
    expect(
      await rows(
        db,
        "select document, tally from annotation_heads where image_id=$1 and complete",
        [digest],
      ),
    ).toEqual([previous]);
    expect(
      await rows(
        db,
        "select column_name from information_schema.columns where table_name='annotations' order by 1",
      ),
    ).toEqual([
      { column_name: "image_id" },
      { column_name: "model_id" },
      { column_name: "revision_id" },
    ]);
    expect(
      await rows(
        db,
        "select image_id, revision_id, annotation from training_snapshot_images order by image_id",
      ),
    ).toEqual([
      { image_id: digest, revision_id: ids[1], annotation: null },
      { image_id: digests.whole, revision_id: null, annotation: foreign },
    ]);
    await expect(
      db.exec("update annotation_revisions set document = document"),
    ).rejects.toThrow();
  } finally {
    await db.close();
  }
});

test("0025 keys framings, detections and attempts exactly as the application does", async () => {
  const db = await before0025();
  try {
    await addVersion(db, "dish", "dish");
    await addVersion(db, "whole", "image");
    await addVersion(db, "retired", "dish");
    await db.exec(
      "update model_versions set retired_at=now() where id='retired'",
    );
    const analyzed = {
      x: 512.3333333333334,
      y: 498.0000000001,
      radius: 401.12000000000006,
    };
    const tiny = { x: 1.5e-7, y: 0, radius: 400 };
    await db.query(
      "update images set dish_override=$2, dish_analysis=$3 where id=$1",
      [
        digests.manual,
        { kind: "dish", circle: tiny },
        { recipe: RECIPE, circle: analyzed },
      ],
    );
    for (const digest of [digests.analyzed, digests.reanalyzed])
      await db.query(
        "update images set dish_analysis=$2, dish_analysis_attempted_at=$3 where id=$1",
        [
          digest,
          { recipe: RECIPE, circle: analyzed },
          digest === digests.analyzed ? "2026-01-01" : "2026-01-03",
        ],
      );
    await db.query("update images set dish_analysis=$2 where id=$1", [
      digests.tiny,
      { recipe: RECIPE, circle: null },
    ]);
    await db.query(
      'update images set dish_override=\'{"kind":"full"}\' where id=$1',
      [digests.whole],
    );
    for (const digest of Object.values(digests)) {
      for (const version of ["dish", "whole", "retired"])
        await addOutcome(db, digest, version);
      await db.query(
        `insert into inference_tasks(image_id,model_version_id,status,attempt,attempts_in_cycle,created_at,available_at,finished_at)
         values($1,'dish','succeeded',1,1,now(),now(),now())`,
        [digest],
      );
      await db.query(
        `insert into inference_attempts(image_id,model_version_id,attempt,worker_id,session_id,started_at,deadline_at,lease_expires_at,finished_at,status,result_digest)
         values($1,'dish',1,'w','s',now(),now()+interval '1 hour',now(),now(),'succeeded','r')`,
        [digest],
      );
    }
    await db.query(
      `update inference_tasks set status='queued', attempt=7, attempts_in_cycle=0, finished_at=null, available_at='infinity' where image_id=$1`,
      [digests.unframed],
    );

    await apply(db, MIGRATION);

    const automatic = dishCoverage({ width: EDGE, height: EDGE }, analyzed)!;
    const chosen: ImageCoverage = { ...automatic, circle: tiny };
    const framings = {
      [digests.manual]: framingDigest(chosen),
      [digests.analyzed]: framingDigest(automatic),
      [digests.reanalyzed]: framingDigest(automatic),
      [digests.tiny]: "full",
      [digests.whole]: "full",
      [digests.unframed]: null,
    };
    const keyed = async (query: string) =>
      Object.fromEntries(
        (await rows<{ image_id: string; key: string | null }>(db, query)).map(
          (row) => [row.image_id, row.key],
        ),
      );
    const outcomes = (version: string) =>
      keyed(
        `select image_id, framing_digest as key from inference_outcomes where model_version_id='${version}'`,
      );
    expect(
      await keyed(
        "select id as image_id, dish_framing_digest as key from images",
      ),
    ).toEqual(framings);
    expect(await outcomes("dish")).toEqual({
      ...framings,
      [digests.reanalyzed]: "legacy",
      [digests.unframed]: "legacy",
    });
    expect(await outcomes("retired")).toEqual({
      ...framings,
      [digests.unframed]: "legacy",
    });
    expect(new Set(Object.values(await outcomes("whole")))).toEqual(
      new Set(["full"]),
    );
    const attempts = await rows<{
      image_id: string;
      framing_digest: string;
      coverage: ImageCoverage | null;
    }>(db, "select image_id, framing_digest, coverage from inference_attempts");
    expect(
      Object.fromEntries(attempts.map((row) => [row.image_id, row.coverage])),
    ).toEqual({
      [digests.manual]: chosen,
      [digests.analyzed]: automatic,
      [digests.reanalyzed]: automatic,
      [digests.tiny]: null,
      [digests.whole]: null,
      [digests.unframed]: null,
    });
    for (const { framing_digest, coverage } of attempts)
      if (framing_digest !== "legacy")
        expect(framing_digest).toBe(framingDigest(coverage));
    expect(
      await rows(
        db,
        "select status, attempt, isfinite(available_at) as finite from inference_tasks where image_id=$1",
        [digests.unframed],
      ),
    ).toEqual([{ status: "succeeded", attempt: 7, finite: true }]);
  } finally {
    await db.close();
  }
});

test("0025 pins the evidence of archived experiments and leaves past records unattributed", async () => {
  const db = await before0025();
  try {
    await addVersion(db, "dish", "dish");
    const confirmed = await addRevision(
      db,
      digests.analyzed,
      [],
      [box("a", 1)],
      true,
    );
    await addHead(db, digests.analyzed, confirmed, [box("a", 1)], true);
    const draft = await addRevision(
      db,
      digests.manual,
      [],
      [box("a", 1)],
      false,
    );
    await addHead(db, digests.manual, draft, [box("a", 1)], false);
    await db.query(
      'update images set unclear=true, dish_override=\'{"kind":"full"}\' where id=$1',
      [digests.manual],
    );
    await addOutcome(db, digests.manual, "dish", 3);
    const photos = [digests.manual, digests.analyzed, digests.unframed];
    const experiments: Record<string, string> = {};
    for (const name of ["Archived", "Active"]) {
      const id = crypto.randomUUID();
      experiments[name] = id;
      const treatment = crypto.randomUUID();
      const observation = crypto.randomUUID();
      await db.query(
        `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,archived_at,pinned_version_id)
         values($1,$2,'','','','','2026-01-01',now(),$3,$4,$5)`,
        [
          id,
          name,
          MODEL,
          name === "Archived" ? "2026-02-01" : null,
          name === "Archived" ? "dish" : null,
        ],
      );
      await db.query(
        "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
        [id, treatment],
      );
      await db.query(
        `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at,counted_classes)
         values($1,$2,'2026-01-01','2026-01-08','',now(),'["seed"]')`,
        [id, observation],
      );
      for (const [index, digest] of photos.entries()) {
        const unit = crypto.randomUUID();
        await db.query(
          "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,$3,$4)",
          [id, unit, `T-${index + 1}`, treatment],
        );
        await db.query(
          "insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename) values($1,$2,$3,$4,$5,'p.jpg')",
          [id, crypto.randomUUID(), unit, observation, digest],
        );
        if (index > 0) continue;
        await db.query(
          "insert into experiment_manual_readings(experiment_id,unit_id,observation_id,tally,recorded_at) values($1,$2,$3,'{\"seed\":1}',now())",
          [id, unit, observation],
        );
        await db.query(
          "insert into experiment_culture_events(experiment_id,id,unit_id,observation_id,type,recorded_at) values($1,$2,$3,$4,'contaminated',now())",
          [id, crypto.randomUUID(), unit, observation],
        );
      }
    }

    await apply(db, MIGRATION);

    expect(
      await rows(
        db,
        `select experiment_id, image_id, model_id, revision_id, detection, detection_tally, unclear
         from experiment_archived_image_pins order by image_id`,
      ),
    ).toEqual([
      {
        experiment_id: experiments.Archived,
        image_id: digests.manual,
        model_id: MODEL,
        revision_id: null,
        detection: detection(digests.manual, "dish", 3),
        detection_tally: { seed: 3 },
        unclear: true,
      },
      {
        experiment_id: experiments.Archived,
        image_id: digests.analyzed,
        model_id: MODEL,
        revision_id: confirmed,
        detection: null,
        detection_tally: null,
        unclear: false,
      },
      {
        experiment_id: experiments.Archived,
        image_id: digests.unframed,
        model_id: MODEL,
        revision_id: null,
        detection: null,
        detection_tally: null,
        unclear: false,
      },
    ]);
    // The detection may have outlived a framing change; the active reading runs again.
    expect(
      await rows(db, "select framing_digest from inference_outcomes"),
    ).toEqual([{ framing_digest: "legacy" }]);
    for (const table of [
      "experiment_manual_readings",
      "experiment_culture_events",
    ])
      expect(await rows(db, `select recorded_by from ${table}`)).toEqual([
        { recorded_by: null },
        { recorded_by: null },
      ]);

    // Only an archived experiment can hold pins.
    await expect(
      db.query("update experiments set archived_at=null where id=$1", [
        experiments.Archived,
      ]),
    ).rejects.toThrow();
    await expect(
      db.query(
        `insert into experiment_archived_image_pins(experiment_id,observation_image_id,model_id,image_id,unclear)
         select experiment_id, id, $2, image_id, false from experiment_observation_images where experiment_id=$1`,
        [experiments.Active, MODEL],
      ),
    ).rejects.toThrow();
    await db.query(
      "delete from experiment_observation_images where experiment_id=$1",
      [experiments.Archived],
    );
    expect(
      await rows(db, "select 1 from experiment_archived_image_pins"),
    ).toEqual([]);
  } finally {
    await db.close();
  }
});
