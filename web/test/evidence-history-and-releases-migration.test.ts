import { afterEach, expect, test } from "bun:test";

import { sheetRows } from "../src/domain/experiments/sheet";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import {
  archiveExperiment,
  deleteObservation,
  deleteUnit,
  experimentDesign,
  manualReadingHistory,
  publishRelease,
  unarchiveExperiment,
} from "../src/server/experiments/public";
import { experimentRecords } from "../src/server/queries/experiment-records";
import { readResult } from "../src/server/queries/read-result";
import { enterCounts } from "../src/server/testing/experiments";
import {
  applyBefore,
  applyFrom,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MIGRATION = "0029_experiment_evidence_history_and_releases";
const AUTHOR = "author";
const IMAGE = "a".repeat(64);
const COUNTED = { ungerminated: 40, germinated: 10 };

let db: MigrationDatabase;
afterEach(() => db.close());

interface Seeded {
  id: string;
  treatment: string;
  /** Counted by hand on both days. */
  counted: string;
  /** Photographed on the first day only. */
  photographed: string;
  empty: string;
  days: [string, string];
}

/** Two days of three units: one counted by hand, one photographed, one with nothing. */
async function addExperiment(
  name: string,
  image: string,
  archived: boolean,
): Promise<Seeded> {
  const seeded: Seeded = {
    id: crypto.randomUUID(),
    treatment: crypto.randomUUID(),
    counted: crypto.randomUUID(),
    photographed: crypto.randomUUID(),
    empty: crypto.randomUUID(),
    days: [crypto.randomUUID(), crypto.randomUUID()],
  };
  const { id, treatment, counted, photographed, empty, days } = seeded;
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,
       archived_at,numerator_classes,baseline_mode,denominator_classes)
     values($1,$2,'Tomato','Seed','Paper','','2026-01-01',now(),$3,$4,'["germinated"]','measured_day','["ungerminated","germinated"]')`,
    [id, name, SEED_DETECTOR.id, archived ? "2026-02-01T00:00:00Z" : null],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
    [id, treatment],
  );
  for (const [index, unit] of [counted, photographed, empty].entries())
    await db.rows(
      "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,$3,$4)",
      [id, unit, `T-${index + 1}`, treatment],
    );
  for (const [index, day] of days.entries()) {
    await db.rows(
      `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at)
       values($1,$2,'2026-01-01',$3,'',now())`,
      [id, day, `2026-01-0${index + 2}`],
    );
    await db.rows(
      `insert into experiment_manual_readings(experiment_id,unit_id,observation_id,tally,recorded_at,recorded_by)
       values($1,$2,$3,$4,$5,$6)`,
      [
        id,
        counted,
        day,
        index === 0 ? COUNTED : { germinated: 30 },
        `2026-01-0${index + 2}T10:20:30.456Z`,
        index === 0 ? AUTHOR : null,
      ],
    );
  }
  await db.rows(
    `insert into images(id,width,height,bytes,received_at,unclear) values($1,100,80,1,now(),false)`,
    [image],
  );
  const photo = crypto.randomUUID();
  await db.rows(
    `insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename)
     values($1,$2,$3,$4,$5,'T-2.jpg')`,
    [id, photo, photographed, days[0], image],
  );
  if (archived)
    await db.rows(
      `insert into experiment_archived_image_pins(experiment_id,observation_image_id,model_id,image_id,unclear)
       values($1,$2,$3,$4,false)`,
      [id, photo, SEED_DETECTOR.id, image],
    );
  return seeded;
}

/** The application's schema before 0029, with one active and one archived experiment in it. */
async function before0029() {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
  await db.rows(
    `insert into models(id,name,classes,numerator_classes,denominator_classes,area,annotation)
     values($1,$1,$2,'["germinated"]',$3,$4,$5) on conflict (id) do nothing`,
    [
      SEED_DETECTOR.id,
      SEED_DETECTOR.classes,
      SEED_DETECTOR.denominatorClasses,
      SEED_DETECTOR.area,
      SEED_DETECTOR.annotation,
    ],
  );
  await db.rows(
    `insert into users(id,name,email,email_verified,role,created_at,updated_at)
     values($1,'Alice','alice@test.invalid',true,'member',now(),now())`,
    [AUTHOR],
  );
  return {
    active: await addExperiment("Active", IMAGE, false),
    archived: await addExperiment("Archived", "b".repeat(64), true),
  };
}

const counts = (relation: string) =>
  db.rows<{ recorded_by: string | null }>(
    `select experiment_id, unit_id, observation_id, tally, recorded_at, recorded_by
     from ${relation} order by experiment_id, unit_id, observation_id`,
  );

test("0029 makes each count that stands the first revision of its cell", async () => {
  const { active, archived } = await before0029();
  const pins = (relation: string) =>
    db.rows(
      `select experiment_id, observation_image_id, model_id, image_id, revision_id, detection, unclear
       from ${relation} order by experiment_id`,
    );
  const [before, pinned] = [
    await counts("experiment_manual_readings"),
    await pins("experiment_archived_image_pins"),
  ];
  expect(before).toHaveLength(4);
  expect(pinned).toHaveLength(1);
  // A revision names its author, who may be gone one day.
  const named = before.map((count) => ({
    ...count,
    recorded_by: count.recorded_by && "Alice",
  }));

  await applyFrom(db, MIGRATION);

  expect(await counts("manual_reading_heads")).toEqual(named);
  expect(await counts("experiment_manual_reading_revisions")).toEqual(named);
  expect(await pins("legacy_archived_image_pins")).toEqual(pinned);
  expect(
    await db.rows(
      `select count(*)::int as revisions, count(parent_revision_id)::int as corrections,
         count(distinct sequence)::int as numbered from experiment_manual_reading_revisions`,
    ),
  ).toEqual([{ revisions: 4, corrections: 0, numbered: 4 }]);
  expect(
    await db.rows(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'experiment_manual_readings' order by ordinal_position`,
    ),
  ).toEqual(
    ["experiment_id", "unit_id", "observation_id", "revision_id"].map(
      (column_name) => ({ column_name }),
    ),
  );

  const app = await db.application();
  for (const { id, counted, days } of [active, archived]) {
    const design = await experimentDesign(id, app);
    const rows = sheetRows(await experimentRecords(design!, app));
    const row = rows.find(({ unit }) => unit.id === counted)!;
    expect(
      row.cells.map(({ reading, denominator, rate }) => [
        reading,
        denominator?.count ?? null,
        rate,
      ]),
    ).toEqual([
      [{ count: 10, source: "manual" }, null, null],
      [{ count: 30, source: "manual" }, 50, 0.6],
    ]);
    const history = await manualReadingHistory(
      id,
      { units: "all", observation: days[0] },
      app,
    );
    expect([...history.values()]).toEqual([
      [
        {
          id: row.cells[0]!.manual!.revisionId,
          number: 1,
          tally: COUNTED,
          recordedAt: "2026-01-02T10:20:30.456Z",
          recordedBy: "Alice",
        },
      ],
    ]);
  }
});

test("0029 lets the application correct, withdraw, release and archive what it migrated", async () => {
  const { active } = await before0029();
  await applyFrom(db, MIGRATION);
  const app = await db.application();
  const day = { experiment: active.id, observation: active.days[0] };
  const enter = (tally: Record<string, number> | null) =>
    app.transaction((tx) =>
      enterCounts(
        { ...day, readings: [{ unit: active.counted, tally }] },
        tx,
        AUTHOR,
      ),
    );
  const release = await app.transaction((tx) =>
    publishRelease(
      { experiment: active.id, label: "As migrated", note: "" },
      tx,
      AUTHOR,
    ),
  );
  expect(release).toMatchObject({ version: 1, createdBy: "Alice" });
  await enter({ ungerminated: 39, germinated: 11 });
  await enter(null);
  const history = await manualReadingHistory(
    active.id,
    { units: "all", observation: active.days[0] },
    app,
  );
  expect(
    history
      .get(active.counted)!
      .map(({ number, tally, recordedBy }) => [number, tally, recordedBy]),
  ).toEqual([
    [3, null, "Alice"],
    [2, { ungerminated: 39, germinated: 11 }, "Alice"],
    [1, COUNTED, "Alice"],
  ]);

  const kept = (await readResult(active.id, { releaseId: release.id }, app))!;
  expect(
    kept.result.rows.find(({ unit }) => unit.id === active.counted)!.cells[0]!
      .manual,
  ).toMatchObject({ tally: COUNTED, recordedBy: "Alice" });
  expect(
    await db.rows(
      "select image_id, annotation_revision_id, detection, unclear from experiment_result_release_images",
    ),
  ).toEqual([
    {
      image_id: IMAGE,
      annotation_revision_id: null,
      detection: null,
      unclear: false,
    },
  ]);

  // Archiving publishes the result the experiment then reads, and reopening leaves it published.
  const bound = () =>
    db.rows(
      `select r.version, r.kind from experiments e
       join experiment_result_releases r on r.id = e.archived_release_id where e.id=$1`,
      [active.id],
    );
  const ref = { experiment: active.id };
  await app.transaction((tx) => archiveExperiment(ref, tx, AUTHOR));
  expect(await bound()).toEqual([{ version: 2, kind: "archived" }]);
  await app.transaction((tx) => unarchiveExperiment(ref, tx));
  expect(await bound()).toEqual([]);
  expect(
    await db.rows(
      "select version, created_by from experiment_result_releases order by version",
    ),
  ).toEqual([
    { version: 1, created_by: "Alice" },
    { version: 2, created_by: "Alice" },
  ]);
});

test("0029 holds a cell's history to one unbroken line that nobody edits", async () => {
  const { active, archived } = await before0029();
  await applyFrom(db, MIGRATION);
  const [root] = await db.rows<{ id: string; sequence: number }>(
    `select id, sequence from experiment_manual_reading_revisions
     where experiment_id=$1 and unit_id=$2 and observation_id=$3`,
    [active.id, active.counted, active.days[0]],
  );
  const revise = (
    parent: string | null,
    {
      id = crypto.randomUUID(),
      unit = active.counted,
      tally = { germinated: 1 } as unknown,
      sequence = 1000,
    } = {},
  ) =>
    db
      .rows(
        `insert into experiment_manual_reading_revisions(id,parent_revision_id,experiment_id,unit_id,observation_id,tally,recorded_at,sequence)
         values($1,$2,$3,$4,$5,$6,now(),$7)`,
        [id, parent, active.id, unit, active.days[0], tally, sequence],
      )
      .then(() => id);
  await expect(revise(null)).rejects.toThrow("manual_revision_one_root");
  await expect(revise(root!.id, { unit: active.empty })).rejects.toThrow(
    "manual_revision_parent_subject_fk",
  );
  await expect(revise(root!.id, { tally: [1] })).rejects.toThrow(
    "manual_revision_tally_check",
  );
  // Nothing follows itself, what is not recorded yet, or what was recorded after it.
  const own = crypto.randomUUID();
  const refused: Parameters<typeof revise>[] = [
    [own, { id: own, unit: active.empty }],
    [crypto.randomUUID()],
    [root!.id, { sequence: root!.sequence }],
    [root!.id, { sequence: root!.sequence - 1 }],
  ];
  for (const values of refused)
    await expect(revise(...values)).rejects.toThrow("already recorded");
  const next = await revise(root!.id, { tally: null });
  await expect(revise(root!.id, { sequence: 1001 })).rejects.toThrow(
    "manual_revision_one_child",
  );

  // What stands follows the revisions by itself: withdrawn, nothing does, and then the next count.
  const stands = async () =>
    (
      await db.rows<{ revision_id: string }>(
        `select revision_id from experiment_manual_readings
         where experiment_id=$1 and unit_id=$2 and observation_id=$3`,
        [active.id, active.counted, active.days[0]],
      )
    ).map(({ revision_id }) => revision_id);
  expect(await stands()).toEqual([]);
  const third = await revise(next, { sequence: 1001 });
  expect(await stands()).toEqual([third]);
  const fourth = await revise(third, { sequence: 1002 });
  expect(await stands()).toEqual([fourth]);

  // Nothing else moves it, not even to where it already stands, and not where there is nothing to move.
  const [elsewhere] = await db.rows<{ id: string }>(
    `select id from experiment_manual_reading_revisions
     where experiment_id=$1 and observation_id=$2`,
    [archived.id, archived.days[0]],
  );
  const heads = () =>
    db.rows("select * from experiment_manual_readings order by revision_id");
  const before = await heads();
  for (const [edit, values] of [
    [
      `insert into experiment_manual_readings(experiment_id,unit_id,observation_id,revision_id)
       values($1,$2,$3,$4)`,
      [active.id, active.empty, active.days[0], fourth],
    ],
    [
      `insert into experiment_manual_readings(experiment_id,unit_id,observation_id,revision_id)
       values($1,$2,$3,$4) on conflict do nothing`,
      [active.id, active.counted, active.days[0], fourth],
    ],
    ["update experiment_manual_readings set revision_id=$1", [root!.id]],
    ["update experiment_manual_readings set revision_id=$1", [elsewhere!.id]],
    ["update experiment_manual_readings set revision_id=revision_id", []],
    ["delete from experiment_manual_readings", []],
    ["delete from experiment_manual_readings where false", []],
    ["truncate experiment_manual_readings", []],
  ] as const)
    await expect(db.rows(edit, [...values]), edit).rejects.toThrow(
      "Manual reading heads follow revisions",
    );
  expect(await heads()).toEqual(before);

  // The author's account is still there, and even so their name does not come off.
  for (const edit of [
    `update experiment_manual_reading_revisions set tally='{"germinated":99}'`,
    "update experiment_manual_reading_revisions set recorded_by=null",
    "update experiment_manual_reading_revisions set recorded_by='Bob'",
    "update experiment_manual_reading_revisions set parent_revision_id=id",
    "delete from experiment_manual_reading_revisions",
  ])
    await expect(db.rows(edit), edit).rejects.toThrow("immutable");

  // A unit or a day with a count that stands cannot go.
  for (const [table, id] of [
    ["experiment_units", active.counted],
    ["experiment_observations", active.days[0]],
  ])
    await expect(
      db.rows(`delete from ${table} where id=$1`, [id]),
      table,
    ).rejects.toThrow(/violates foreign key constraint/);
  await db.rows("delete from users where id=$1", [AUTHOR]);
  expect(
    await db.rows(
      `select distinct recorded_by from experiment_manual_reading_revisions
       where observation_id=$1 and parent_revision_id is null`,
      [active.days[0]],
    ),
  ).toEqual([{ recorded_by: "Alice" }]);
});

test("0029 keeps the history of a unit or a day that is gone, and takes no more of it", async () => {
  const { active, archived } = await before0029();
  await applyFrom(db, MIGRATION);
  const app = await db.application();
  const withdraw = ({ id, counted }: Seeded, observation: string) =>
    app.transaction((tx) =>
      enterCounts(
        {
          experiment: id,
          observation,
          readings: [{ unit: counted, tally: null }],
        },
        tx,
      ),
    );
  const history = (experiment: string) =>
    db.rows<{ observation_id: string; tally: unknown }>(
      `select observation_id, tally from experiment_manual_reading_revisions
       where experiment_id=$1 order by observation_id, sequence`,
      [experiment],
    );
  const [first, second] = active.days;
  await withdraw(active, first);
  await withdraw(active, second);
  const whole = await history(active.id);
  expect(whole).toHaveLength(4);
  await app.transaction((tx) =>
    deleteObservation({ experiment: active.id, observation: second }, tx),
  );
  await app.transaction((tx) =>
    deleteUnit({ experiment: active.id, unit: active.counted }, tx),
  );
  expect(await history(active.id)).toEqual(whole);

  // There is nothing left to count on that day or of that unit, and there never was of another one's.
  const count = (unit: string, observation: string) =>
    db.rows(
      `insert into experiment_manual_reading_revisions(id,experiment_id,unit_id,observation_id,tally,recorded_at)
       values(gen_random_uuid(),$1,$2,$3,'{"germinated":1}',now())`,
      [active.id, unit, observation],
    );
  for (const unit of [active.counted, archived.counted])
    await expect(count(unit, first)).rejects.toThrow(
      "is about a unit of its experiment",
    );
  for (const day of [second, archived.days[0]])
    await expect(count(active.empty, day)).rejects.toThrow(
      "is about an observation of its experiment",
    );
  await count(active.empty, first);

  // An experiment that was never released still goes whole.
  await db.rows("update experiments set archived_at=null where id=$1", [
    archived.id,
  ]);
  for (const day of archived.days) await withdraw(archived, day);
  await db.rows(
    "delete from experiment_observation_images where experiment_id=$1",
    [archived.id],
  );
  await db.rows("delete from legacy_archived_image_pins");
  await db.rows("delete from experiments where id=$1", [archived.id]);
  expect(await history(archived.id)).toEqual([]);
  expect(await history(active.id)).toHaveLength(5);
});

test("0029 numbers releases once each and keeps them, their experiment and their photographs", async () => {
  const { active, archived } = await before0029();
  await applyFrom(db, MIGRATION);
  const release = (
    version: number,
    label = "Release",
    about: string | null = active.id,
    kind = "published",
  ) => {
    const id = crypto.randomUUID();
    // The photographs come first, in the transaction that then adds the release.
    return db
      .rows(
        `with evidence as (
           insert into experiment_result_release_images(release_id,image_id,unclear)
           values($1,$7,false) returning release_id
         )
         insert into experiment_result_releases(id,experiment_id,version,kind,label,created_at,created_by,snapshot)
         select release_id,$2,$3,$4,$5,now(),'Alice',$6 from evidence`,
        [
          id,
          active.id,
          version,
          kind,
          label,
          { schemaVersion: 1, design: { experiment: { id: about } } },
          IMAGE,
        ],
      )
      .then(() => id);
  };
  const id = await release(1);
  const refused: [Parameters<typeof release>, string][] = [
    [[1], "experiment_result_releases_version"],
    [[0], "experiment_result_releases_version_check"],
    [[2, ""], "experiment_result_releases_label_check"],
    [[2, " Padded"], "experiment_result_releases_label_check"],
    [[2, "x".repeat(121)], "experiment_result_releases_label_check"],
    [
      [2, "Of another", archived.id],
      "experiment_result_releases_snapshot_check",
    ],
    [[2, "Of nothing", null], "experiment_result_releases_snapshot_check"],
    [
      [2, "Of a kind", active.id, "draft"],
      "experiment_result_releases_kind_check",
    ],
  ];
  for (const [values, constraint] of refused)
    await expect(release(...values), JSON.stringify(values)).rejects.toThrow(
      constraint,
    );

  // Published, it rests on what it was published with. Nothing waits for one never published either.
  const evidence = (release: string, image: string) =>
    db.rows(
      "insert into experiment_result_release_images(release_id,image_id,unclear) values($1,$2,false)",
      [release, image],
    );
  await expect(evidence(id, "b".repeat(64))).rejects.toThrow(
    "Result release evidence is closed",
  );
  await expect(evidence(crypto.randomUUID(), IMAGE)).rejects.toThrow(
    "result_release_images_release_fk",
  );
  // The author's account is still there, and even so their name does not come off.
  for (const edit of [
    "update experiment_result_releases set label='Other'",
    "update experiment_result_releases set created_by=null",
    "update experiment_result_releases set snapshot=snapshot || '{\"note\":1}'",
    "delete from experiment_result_releases",
    "update experiment_result_release_images set annotation_revision_id=null",
    "update experiment_result_release_images set unclear=true",
    "delete from experiment_result_release_images",
  ])
    await expect(db.rows(edit), edit).rejects.toThrow("immutable");

  // Foreign keys alone stop a plain truncate of the referenced tables, but not a cascade.
  for (const [table, message] of [
    ["experiment_result_releases", "Result releases are immutable"],
    ["experiment_result_release_images", "Result releases are immutable"],
    [
      "experiment_manual_reading_revisions",
      "Manual reading revisions are immutable",
    ],
  ] as const) {
    const rows = () => db.rows(`select * from ${table} order by 1, 2`);
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    await expect(db.rows(`truncate ${table}`)).rejects.toThrow(
      table === "experiment_result_release_images" ? message : "foreign key",
    );
    await expect(db.rows(`truncate ${table} cascade`)).rejects.toThrow(message);
    expect(await rows()).toEqual(before);
  }

  // Only an archived experiment reads a release, and only one of its own.
  const read = (experiment: string) =>
    db.rows("update experiments set archived_release_id=$1 where id=$2", [
      id,
      experiment,
    ]);
  await expect(read(active.id)).rejects.toThrow(
    "experiments_archived_release_check",
  );
  await expect(read(archived.id)).rejects.toThrow(
    "experiments_archived_release_fk",
  );

  await db.rows("delete from experiment_observation_images");
  await expect(
    db.rows("delete from images where id=$1", [IMAGE]),
  ).rejects.toThrow("result_release_images_image_fk");
  // Every count that stands is withdrawn, or they would keep the experiments by themselves.
  await db.rows(
    `insert into experiment_manual_reading_revisions(id,parent_revision_id,experiment_id,unit_id,observation_id,recorded_at)
     select gen_random_uuid(),revision_id,experiment_id,unit_id,observation_id,now() from experiment_manual_readings`,
  );
  await expect(
    db.rows("delete from experiments where id=$1", [active.id]),
  ).rejects.toThrow("result_release_experiment_fk");
  // An experiment without a release still goes, with its history.
  await db.rows("delete from legacy_archived_image_pins");
  await db.rows("delete from experiments where id=$1", [archived.id]);
  await db.rows("delete from users where id=$1", [AUTHOR]);
  expect(
    await db.rows("select version, created_by from experiment_result_releases"),
  ).toEqual([{ version: 1, created_by: "Alice" }]);
});
