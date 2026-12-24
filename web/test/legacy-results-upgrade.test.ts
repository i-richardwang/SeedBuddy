import { afterEach, expect, test } from "bun:test";

import { countChange } from "../src/domain/experiments/cell-reading";
import {
  diffResults,
  type ExperimentResult,
  isSameResult,
} from "../src/domain/experiments/result";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import type { Tally } from "../src/domain/models/classes";
import { STANDARD_RECIPE } from "../src/domain/training/recipes";
import { experimentLongTable } from "../src/features/experiments/long-table";
import { experimentWorkbook } from "../src/features/experiments/workbook";
import {
  archiveExperiment,
  deleteExperiment,
  unarchiveExperiment,
  upgradeLegacyResults,
} from "../src/server/experiments/public";
import type { Executor } from "../src/server/infra/db/client";
import { readResult } from "../src/server/queries/read-result";
import {
  applyBefore,
  applyFrom,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MODEL = SEED_DETECTOR.id;
const VERSION = "v1";
const VIABLE = ["ungerminated", "germinated", "dead"];
const EDGE = 1000;

let db: MigrationDatabase;
afterEach(() => db.close());

function instances(tally: Tally, scored: boolean) {
  return Object.entries(tally).flatMap(([name, count]) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${name}-${index}`,
      class: name,
      bbox: { x: index, y: 1, width: 5, height: 5 },
      ...(scored && { score: 0.9 }),
    })),
  );
}

const frame = (digest: string) => ({ digest, width: EDGE, height: EDGE });

const detection = (digest: string, tally: Tally) => ({
  schemaVersion: 1,
  image: frame(digest),
  producer: {
    modelVersionId: VERSION,
    artifactDigest: "b".repeat(64),
    runtime: {},
  },
  instances: instances(tally, true),
});

let photographs = 0;
async function addImage() {
  const digest = (++photographs).toString(16).padStart(64, "0");
  await db.rows(
    "insert into images(id,width,height,bytes,received_at) values($1,$2,$2,1,now())",
    [digest, EDGE],
  );
  return digest;
}

/** Confirms an annotation of a photograph, over the one that stands. */
async function review(digest: string, tally: Tally) {
  const id = crypto.randomUUID();
  await db.rows(
    `insert into annotation_revisions(id,parent_revision_id,image_id,model_id,actor,source,before_complete,complete,ops,delta,document,created_at)
     values($1,(select revision_id from annotations where image_id=$2 and model_id=$3),$2,$3,'reviewer','human',false,true,'[]',$4,$5,now())`,
    [
      id,
      digest,
      MODEL,
      { before: [], after: [] },
      {
        schemaVersion: 1,
        image: frame(digest),
        instances: instances(tally, false),
      },
    ],
  );
  await db.rows(
    `insert into annotations(image_id,model_id,revision_id) values($1,$2,$3)
     on conflict (image_id,model_id) do update set revision_id=excluded.revision_id`,
    [digest, MODEL, id],
  );
  return id;
}

async function detect(digest: string, tally: Tally) {
  await db.rows(
    `insert into inference_outcomes(image_id,model_version_id,framing_digest,document,recorded_at)
     values($1,$2,'full',$3,now())
     on conflict (image_id,model_version_id) do update set document=excluded.document`,
    [digest, VERSION, detection(digest, tally)],
  );
}

type Reading =
  | { manual: Tally }
  | { photograph: string; reviewed?: string; detected?: Tally };

interface Setup {
  archived?: boolean;
  days: { on: string; counted: string[] }[];
  /** What each unit reads, day by day. `baseline` counts its denominator on another day than the first. */
  units?: { baseline?: number; readings: Reading[] }[];
}

/** An experiment as 0027 stored it, with the pins that archiving it then wrote. */
async function addExperiment(
  name: string,
  { archived = false, days, units = [{ readings: [] }] }: Setup,
) {
  const id = crypto.randomUUID();
  const treatment = crypto.randomUUID();
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,archived_at,pinned_version_id)
     values($1,$2,'Tomato','Seed','Paper','','2026-01-01',now(),$3,$4,$5)`,
    [
      id,
      name,
      MODEL,
      archived ? "2026-02-01T00:00:00Z" : null,
      archived ? VERSION : null,
    ],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
    [id, treatment],
  );
  const observations: string[] = [];
  for (const { on, counted } of days) {
    const observation = crypto.randomUUID();
    observations.push(observation);
    await db.rows(
      `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at,counted_classes)
       values($1,$2,'2026-01-01',$3,'',now(),$4)`,
      [id, observation, on, counted],
    );
  }
  for (const [index, { baseline, readings }] of units.entries()) {
    const unit = crypto.randomUUID();
    await db.rows(
      "insert into experiment_units(experiment_id,id,code,treatment_id,baseline_observation_id) values($1,$2,$3,$4,$5)",
      [
        id,
        unit,
        `T-${index + 1}`,
        treatment,
        baseline === undefined ? null : observations[baseline],
      ],
    );
    for (const [day, reading] of readings.entries()) {
      const observation = observations[day];
      if ("manual" in reading) {
        await db.rows(
          `insert into experiment_manual_readings(experiment_id,unit_id,observation_id,tally,recorded_at)
           values($1,$2,$3,$4,now())`,
          [id, unit, observation, reading.manual],
        );
        continue;
      }
      const { photograph, reviewed = null, detected } = reading;
      const photo = crypto.randomUUID();
      await db.rows(
        `insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename)
         values($1,$2,$3,$4,$5,'p.jpg')`,
        [id, photo, unit, observation, photograph],
      );
      if (archived)
        await db.rows(
          `insert into experiment_archived_image_pins(experiment_id,observation_image_id,model_id,image_id,revision_id,detection,unclear)
           values($1,$2,$3,$4,$5,$6,false)`,
          [
            id,
            photo,
            MODEL,
            photograph,
            reviewed,
            detected ? detection(photograph, detected) : null,
          ],
        );
    }
  }
  return id;
}

/** A database of the release before 0028, with every kind of experiment the upgrade meets. */
async function before0028() {
  db = await openMigrationDatabase();
  await applyBefore(db, "0028_experiment_measurement_protocol");
  await db.rows(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,$1,$2,$3,$4,$5) on conflict (id) do nothing`,
    [
      MODEL,
      SEED_DETECTOR.classes,
      VIABLE,
      SEED_DETECTOR.area,
      SEED_DETECTOR.annotation,
    ],
  );
  await db.rows(
    `insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
     values('record',$1,now(),'{}','offline','{}',false)`,
    [MODEL],
  );
  await db.rows(
    `insert into model_versions(id,model_id,created_at,source,classes,artifact,weights_key,training_record_id)
     values($1,$2,now(),$3,$4,$5,'weights','record')`,
    [
      VERSION,
      MODEL,
      {
        kind: "import",
        bundleDigest: "d".repeat(64),
        provenance: {
          corpus: {
            description: "Trial",
            snapshotId: null,
            fingerprint: null,
            trainDigests: [],
          },
          selectedEpoch: null,
          codeRevision: null,
          effectiveParameters: {},
        },
      },
      SEED_DETECTOR.classes,
      {
        kind: "ultralytics",
        digest: "b".repeat(64),
        weights: { digest: "c".repeat(64), bytes: 1 },
        inference: {
          confidence: 0.4,
          imageSize: 768,
          maxDetections: 500,
          endToEnd: false,
          area: "image",
        },
        validation: {
          precision: 0.6,
          recall: 0.5,
          map50: 0.8,
          map50To95: 0.4,
          fitness: 0.44,
        },
        training: STANDARD_RECIPE,
      },
    ],
  );
  await db.rows("update models set current_version_id=$1 where id=$2", [
    VERSION,
    MODEL,
  ]);

  const three = [
    { on: "2026-01-02", counted: VIABLE },
    { on: "2026-01-07", counted: ["germinated", "dead"] },
    { on: "2026-01-14", counted: ["germinated"] },
  ];
  const [sown, sprouting, sprouted, lone] = [
    await addImage(),
    await addImage(),
    await addImage(),
    await addImage(),
  ];
  const reviewed = {
    sown: await review(sown, { ungerminated: 7, germinated: 1, dead: 2 }),
    sprouted: await review(sprouted, { ungerminated: 4, germinated: 5 }),
  };
  await detect(sprouting, { ungerminated: 5, germinated: 3, dead: 2 });

  const byHand: Reading[] = [
    { manual: { ungerminated: 7, germinated: 1, empty: 3, dead: 2 } },
    { manual: { ungerminated: 5, germinated: 3, empty: 3, dead: 2 } },
    { manual: { ungerminated: 4, germinated: 5, empty: 3, dead: 1 } },
  ];
  const experiments = {
    archived: await addExperiment("Archived, three days", {
      archived: true,
      days: three,
      units: [
        {
          readings: [
            { photograph: sown, reviewed: reviewed.sown },
            {
              photograph: sprouting,
              detected: { ungerminated: 5, germinated: 3, dead: 2 },
            },
            { photograph: sprouted, reviewed: reviewed.sprouted },
          ],
        },
        // Its baseline is the second day, counted by the first day's classes.
        { baseline: 1, readings: byHand },
      ],
    }),
    single: await addExperiment("Archived, one day", {
      archived: true,
      days: [{ on: "2026-01-02", counted: ["ungerminated", "dead"] }],
      units: [
        {
          readings: [
            {
              photograph: lone,
              detected: { ungerminated: 6, germinated: 3, dead: 4 },
            },
          ],
        },
      ],
    }),
    // Somebody chose these classes for themselves, whatever the model counts.
    ownClasses: await addExperiment("Active, own classes", {
      days: [{ on: "2026-01-02", counted: ["germinated", "dead"] }],
      units: [{ readings: [byHand[1]!] }],
    }),
    ownClassesKept: await addExperiment("Archived, own classes", {
      archived: true,
      days: [{ on: "2026-01-02", counted: ["germinated", "dead"] }],
      units: [
        {
          readings: [
            {
              photograph: lone,
              detected: { ungerminated: 6, germinated: 1, dead: 4 },
            },
          ],
        },
      ],
    }),
    active: await addExperiment("Active, three days", {
      days: three,
      units: [{ readings: byHand }],
    }),
    lossless: await addExperiment("Active, one meaning", {
      days: [
        { on: "2026-01-02", counted: ["germinated"] },
        { on: "2026-01-07", counted: ["germinated"] },
      ],
      units: [
        {
          readings: [
            { manual: { germinated: 2 } },
            { manual: { germinated: 4 } },
          ],
        },
      ],
    }),
    empty: await addExperiment("Archived, nothing recorded", {
      archived: true,
      days: three,
    }),
  };

  // Since it was archived, its photographs were annotated again, read again and called unclear.
  await review(sprouted, { germinated: 9 });
  await detect(sprouting, { germinated: 1 });
  await db.rows("update images set unclear=true where id=$1", [sown]);
  return { experiments, reviewed, photographs: { sown, sprouting, sprouted } };
}

async function migrated() {
  const seeded = await before0028();
  await applyFrom(db, "0028_experiment_measurement_protocol");
  return { ...seeded, app: await db.application() };
}

const live = async (experiment: string, app: Executor) =>
  (await readResult(experiment, "live", app))!;

/** Count, denominator and rate of every unit on every day. */
const numbers = ({ rows }: ExperimentResult) =>
  rows.map(({ cells }) =>
    cells.map(({ reading, denominator, rate }) => [
      reading?.count ?? null,
      denominator?.count ?? null,
      rate,
    ]),
  );

const releases = () =>
  db.rows<{ id: string; experiment_id: string; archived: boolean }>(
    `select r.id, r.experiment_id, r.version, r.kind, r.label, r.created_by,
       e.archived_release_id is not distinct from r.id as archived, r.snapshot
     from experiment_result_releases r join experiments e on e.id = r.experiment_id
     order by e.name, r.version`,
  );

const leftovers = async () => {
  const [row] = await db.rows(
    `select
       (select count(*)::int from experiment_observations where legacy_counted_classes is not null) as days,
       (select count(*)::int from legacy_archived_image_pins) as pins`,
  );
  return row;
};

test("the upgrade keeps every result that days of different classes gave, to the last digit", async () => {
  const { experiments, reviewed, photographs, app } = await migrated();
  expect(await leftovers()).toEqual({ days: 14, pins: 5 });

  // Servers that start together take turns, and one of them finds nothing left to do.
  await Promise.all([upgradeLegacyResults(app), upgradeLegacyResults(app)]);

  const archived = await live(experiments.archived, app);
  expect(archived.release).toMatchObject({
    version: 1,
    kind: "upgraded",
    createdBy: null,
    effectiveVersionId: VERSION,
  });
  expect(numbers(archived.result)).toEqual([
    [
      [10, null, null],
      [5, 10, 0.5],
      [5, 10, 0.5],
    ],
    [
      [10, null, null],
      [5, null, null],
      [5, 10, 0.5],
    ],
  ]);
  expect(
    archived.result.summary.cells.map(({ count, rate }) => [
      count?.mean ?? null,
      rate?.mean ?? null,
    ]),
  ).toEqual([
    [10, null],
    [5, 0.5],
    [5, 0.5],
  ]);
  // It is read off what the experiment pinned, not what its photographs have become since. The pins
  // never said which part of a photograph was read, so neither that nor the dish is made up for them.
  const unknown = { framing_digest: null, dish: null };
  expect(
    await db.rows(
      `select i.image_id, i.annotation_revision_id, i.detection_tally, i.unclear,
         i.framing_digest, i.dish
       from experiment_result_release_images i where i.release_id=$1 order by i.image_id`,
      [archived.release!.id],
    ),
  ).toEqual([
    {
      image_id: photographs.sown,
      annotation_revision_id: reviewed.sown,
      detection_tally: null,
      unclear: false,
      ...unknown,
    },
    {
      image_id: photographs.sprouting,
      annotation_revision_id: null,
      detection_tally: { ungerminated: 5, germinated: 3, dead: 2 },
      unclear: false,
      ...unknown,
    },
    {
      image_id: photographs.sprouted,
      annotation_revision_id: reviewed.sprouted,
      detection_tally: null,
      unclear: false,
      ...unknown,
    },
  ]);
  const [header, ...lines] = experimentLongTable(
    archived.result,
    archived.release,
  );
  const column = (name: string) =>
    lines.map((line) => line[header!.indexOf(name)]);
  expect(column("numerator_classes").slice(0, 3)).toEqual([
    "ungerminated;germinated;dead",
    "germinated;dead",
    "germinated",
  ]);
  expect(column("numerator_count").slice(0, 3)).toEqual([10, 5, 5]);
  expect(column("rate").slice(0, 3)).toEqual([null, 0.5, 0.5]);

  // Five and five a week apart are not no change: the days counted different things.
  const { observations } = archived.result.design;
  const [unit] = archived.result.rows;
  const day = (at: number) => ({
    observation: observations[at]!,
    reading: unit!.cells[at]!.reading,
  });
  expect(countChange(day(0), day(1))).toBeNull();
  expect(countChange(day(1), day(2))).toBeNull();
  // Nor does the workbook claim one formula over all of them.
  const { sheets } = experimentWorkbook(
    archived.result,
    "2026-12-23",
    archived.release,
  );
  for (const sheet of sheets) {
    const texts = sheet.rows
      .flat()
      .flatMap((cell) => (cell.kind === "text" ? cell.text : []));
    expect(texts.filter((text) => text.includes("÷ first"))).toEqual([
      "Each observation by its own classes (result from before the upgrade) · that day's counted classes ÷ first observation (Ungerminated + Germinated + Dead)",
    ]);
    expect(texts.some((text) => text.endsWith("Germinated and Dead"))).toBe(
      true,
    );
  }

  // One day that counted no germinated seeds still says how many there were.
  const single = await live(experiments.single, app);
  expect(single.release).toMatchObject({ version: 1, kind: "upgraded" });
  expect(numbers(single.result)).toEqual([[[10, null, null]]]);
  expect(single.result.summary.cells[0]!.count).toMatchObject({
    n: 1,
    mean: 10,
  });

  // Classes somebody chose for a single day are what the experiment goes on counting.
  const own = await live(experiments.ownClasses, app);
  expect(own.release).toBeNull();
  expect(own.result.design.experiment.measurement).toMatchObject({
    numeratorClasses: ["germinated", "dead"],
  });
  expect(numbers(own.result)).toEqual([[[5, null, null]]]);
  const ownKept = await live(experiments.ownClassesKept, app);
  expect(ownKept.release).toMatchObject({ version: 1, kind: "upgraded" });
  expect(numbers(ownKept.result)).toEqual([[[5, null, null]]]);

  const empty = await live(experiments.empty, app);
  expect(empty.release).toBeNull();
  expect(
    (await releases()).map(({ experiment_id, archived }) => [
      experiment_id,
      archived,
    ]),
  ).toEqual([
    [experiments.active, false],
    [experiments.single, true],
    [experiments.ownClassesKept, true],
    [experiments.archived, true],
  ]);
  expect(await leftovers()).toEqual({ days: 0, pins: 0 });
});

test("an active experiment goes on under its new measurement, beside the result it used to give", async () => {
  const { experiments, app } = await migrated();
  await upgradeLegacyResults(app);

  const { id } = (await releases()).find(
    ({ experiment_id }) => experiment_id === experiments.active,
  )!;
  const before = (await readResult(
    experiments.active,
    { releaseId: id },
    app,
  ))!;
  const after = await live(experiments.active, app);
  expect(before.release).toMatchObject({ kind: "upgraded", version: 1 });
  expect(after.release).toBeNull();
  expect(numbers(before.result)).toEqual([
    [
      [10, null, null],
      [5, 10, 0.5],
      [5, 10, 0.5],
    ],
  ]);
  expect(numbers(after.result)).toEqual([
    [
      [1, null, null],
      [3, 10, 0.3],
      [5, 10, 0.5],
    ],
  ]);
  const diff = diffResults(before.result, after.result);
  expect(isSameResult(diff)).toBe(false);
  expect(
    diff.conditions.map(({ field, before, after }) => [field, before, after]),
  ).toEqual([
    ["numerator_classes", "ungerminated;germinated;dead", "germinated"],
    ["numerator_classes", "germinated;dead", "germinated"],
  ]);
  expect(
    diff.cells.map(({ observation, before, after }) => [
      observation.observedOn,
      before.count,
      after.count,
      before.rate,
      after.rate,
    ]),
  ).toEqual([
    ["2026-01-02", 10, 1, null, null],
    ["2026-01-07", 5, 3, 0.5, 0.3],
  ]);
  expect(diff.statistics).toHaveLength(2);

  // Nothing is lost where every day counted the same, so nothing is kept.
  const lossless = await live(experiments.lossless, app);
  expect(lossless.release).toBeNull();
  expect(numbers(lossless.result)).toEqual([
    [
      [2, null, null],
      [4, 2, 2],
    ],
  ]);
});

test("the upgrade can run again at every start and changes nothing more", async () => {
  const { experiments, app } = await migrated();
  await upgradeLegacyResults(app);
  const [kept, evidence] = [
    await releases(),
    await db.rows(
      "select * from experiment_result_release_images order by release_id, image_id",
    ),
  ];
  expect(kept).toHaveLength(4);
  await upgradeLegacyResults(app);
  await upgradeLegacyResults(app);
  expect(await releases()).toEqual(kept);
  expect(
    await db.rows(
      "select * from experiment_result_release_images order by release_id, image_id",
    ),
  ).toEqual(evidence);

  // Reopened, an experiment reads its photographs as they are now. The result it had stays.
  await app.transaction((tx) =>
    unarchiveExperiment({ experiment: experiments.archived }, tx),
  );
  await upgradeLegacyResults(app);
  const reopened = await live(experiments.archived, app);
  expect(reopened.release).toBeNull();
  expect(numbers(reopened.result)[0]).toEqual([
    [1, null, null],
    [1, null, null],
    [9, null, null],
  ]);
  await app.transaction((tx) =>
    archiveExperiment({ experiment: experiments.archived }, tx),
  );
  expect((await live(experiments.archived, app)).release).toMatchObject({
    version: 2,
    kind: "archived",
  });

  const empty = { experiment: experiments.empty };
  await app.transaction((tx) => unarchiveExperiment(empty, tx));
  await db.rows("delete from experiment_observations where experiment_id=$1", [
    experiments.empty,
  ]);
  await app.transaction((tx) => deleteExperiment(empty, tx));
});
