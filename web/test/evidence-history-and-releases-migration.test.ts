import { afterEach, expect, test } from "bun:test";

import { sheetRows } from "../src/domain/experiments/sheet";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import {
  deleteUnit,
  manualReadingHistory,
  publishRelease,
  readFrozenResult,
  recordManualReadings,
} from "../src/server/experiments/public";
import { experimentDesign } from "../src/server/queries/experiment-design";
import { experimentRecords } from "../src/server/queries/experiment-records";
import { releaseRecords } from "../src/server/queries/release-records";
import {
  applyBefore,
  applyMigration,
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
  db.rows(
    `select experiment_id, unit_id, observation_id, tally, recorded_at, recorded_by
     from ${relation} order by experiment_id, unit_id, observation_id`,
  );

test("0029 makes each count that stands the first revision of its cell", async () => {
  const { active, archived } = await before0029();
  const pins = () =>
    db.rows(
      "select * from experiment_archived_image_pins order by experiment_id",
    );
  const [before, pinned] = [
    await counts("experiment_manual_readings"),
    await pins(),
  ];
  expect(before).toHaveLength(4);

  await applyMigration(db, MIGRATION);

  expect(await counts("manual_reading_heads")).toEqual(before);
  expect(await counts("experiment_manual_reading_revisions")).toEqual(before);
  expect(await pins()).toEqual(pinned);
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

test("0029 lets the application correct, withdraw and release what it migrated", async () => {
  const { active, archived } = await before0029();
  await applyMigration(db, MIGRATION);
  const app = await db.application();
  const day = { experiment: active.id, observation: active.days[0] };
  const enter = (tally: Record<string, number> | null) =>
    app.transaction((tx) =>
      recordManualReadings(
        { ...day, readings: [{ unit: active.counted, tally }] },
        tx,
        AUTHOR,
      ),
    );
  const release = await app.transaction((tx) =>
    publishRelease(
      { experiment: active.id, label: "As migrated", note: "" },
      releaseRecords,
      tx,
      AUTHOR,
    ),
  );
  await enter({ ungerminated: 39, germinated: 11 });
  await enter(null);
  const history = await manualReadingHistory(
    active.id,
    { units: "all", observation: active.days[0] },
    app,
  );
  expect(
    history.get(active.counted)!.map(({ number, tally }) => [number, tally]),
  ).toEqual([
    [3, null],
    [2, { ungerminated: 39, germinated: 11 }],
    [1, COUNTED],
  ]);

  const result = (await readFrozenResult(
    { experiment: active.id, release: release.id },
    app,
  ))!;
  expect(result.release.createdBy).toBe("Alice");
  expect(
    result.records.manualReadings.find(
      ({ observation }) => observation === active.days[0],
    )!.tally,
  ).toEqual(COUNTED);
  expect(
    await db.rows(
      "select image_id, annotation_revision_id from experiment_result_release_images",
    ),
  ).toEqual([{ image_id: IMAGE, annotation_revision_id: null }]);

  // An archived experiment is released from what it pinned, and stays archived.
  const second = await app.transaction((tx) =>
    publishRelease(
      { experiment: archived.id, label: "Archived", note: "" },
      releaseRecords,
      tx,
    ),
  );
  expect(second.version).toBe(1);
  expect(
    await db.rows(
      "select archived from experiments where id=$1 and archived_at is not null",
      [archived.id],
    ),
  ).toEqual([{ archived: true }]);
});

test("0029 holds a cell's history to one unbroken line that nobody edits", async () => {
  const { active, archived } = await before0029();
  await applyMigration(db, MIGRATION);
  const [root] = await db.rows<{ id: string }>(
    `select id from experiment_manual_reading_revisions
     where experiment_id=$1 and unit_id=$2 and observation_id=$3`,
    [active.id, active.counted, active.days[0]],
  );
  const revise = (
    parent: string | null,
    unit = active.counted,
    tally: unknown = { germinated: 1 },
  ) => {
    const id = crypto.randomUUID();
    return db
      .rows(
        `insert into experiment_manual_reading_revisions(id,parent_revision_id,experiment_id,unit_id,observation_id,tally,recorded_at)
         values($1,$2,$3,$4,$5,$6,now())`,
        [id, parent, active.id, unit, active.days[0], tally],
      )
      .then(() => id);
  };
  await expect(revise(null)).rejects.toThrow("manual_revision_one_root");
  await expect(revise(root!.id, active.empty)).rejects.toThrow(
    "manual_revision_parent_subject_fk",
  );
  await expect(revise(root!.id, active.counted, [1])).rejects.toThrow(
    "manual_revision_tally_check",
  );
  const next = await revise(root!.id, active.counted, null);
  await expect(revise(root!.id)).rejects.toThrow("manual_revision_one_child");

  // What stands is a revision of that very cell.
  await expect(
    db.rows(
      "update experiment_manual_readings set revision_id=$1 where experiment_id=$2",
      [next, archived.id],
    ),
  ).rejects.toThrow("manual_reading_revision_fk");
  for (const edit of [
    `update experiment_manual_reading_revisions set tally='{"germinated":99}'`,
    `update experiment_manual_reading_revisions set recorded_by='${AUTHOR}'`,
    "delete from experiment_manual_reading_revisions",
  ])
    await expect(db.rows(edit)).rejects.toThrow("immutable");

  // A unit with a count that stands cannot go, and its history cannot go without it.
  await expect(
    db.rows("delete from experiment_units where id=$1", [active.counted]),
  ).rejects.toThrow(/violates foreign key constraint/);
  const app = await db.application();
  await app.transaction(async (tx) => {
    for (const observation of active.days)
      await recordManualReadings(
        {
          experiment: active.id,
          observation,
          readings: [{ unit: active.counted, tally: null }],
        },
        tx,
      );
    await deleteUnit({ experiment: active.id, unit: active.counted }, tx);
  });
  expect(
    await db.rows(
      "select id from experiment_manual_reading_revisions where unit_id=$1",
      [active.counted],
    ),
  ).toEqual([]);

  await db.rows("delete from users where id=$1", [AUTHOR]);
  expect(
    await db.rows(
      "select distinct recorded_by from experiment_manual_reading_revisions",
    ),
  ).toEqual([{ recorded_by: null }]);
});

test("0029 numbers releases once each and keeps them, their experiment and their photographs", async () => {
  const { active, archived } = await before0029();
  await applyMigration(db, MIGRATION);
  const release = (
    version: number,
    label = "Release",
    about: string | null = active.id,
  ) => {
    const id = crypto.randomUUID();
    return db
      .rows(
        `insert into experiment_result_releases(id,experiment_id,version,label,created_at,created_by,snapshot)
         values($1,$2,$3,$4,now(),$5,$6)`,
        [
          id,
          active.id,
          version,
          label,
          AUTHOR,
          { schemaVersion: 1, records: { experiment: { id: about } } },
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
  ];
  for (const [values, constraint] of refused)
    await expect(release(...values), JSON.stringify(values)).rejects.toThrow(
      constraint,
    );

  await db.rows(
    "insert into experiment_result_release_images(release_id,image_id) values($1,$2)",
    [id, IMAGE],
  );
  for (const edit of [
    "update experiment_result_releases set label='Other'",
    "update experiment_result_releases set snapshot=snapshot || '{\"note\":1}'",
    "delete from experiment_result_releases",
    "update experiment_result_release_images set annotation_revision_id=null",
    "delete from experiment_result_release_images",
  ])
    await expect(db.rows(edit), edit).rejects.toThrow("immutable");

  await db.rows("delete from experiment_observation_images");
  await expect(
    db.rows("delete from images where id=$1", [IMAGE]),
  ).rejects.toThrow("result_release_images_image_fk");
  await db.rows("delete from experiment_manual_readings");
  await expect(
    db.rows("delete from experiments where id=$1", [active.id]),
  ).rejects.toThrow("result_release_experiment_fk");
  // An experiment without a release still goes, with its history.
  await db.rows("delete from experiments where id=$1", [archived.id]);
  await db.rows("delete from users where id=$1", [AUTHOR]);
  expect(
    await db.rows("select version, created_by from experiment_result_releases"),
  ).toEqual([{ version: 1, created_by: null }]);
});
