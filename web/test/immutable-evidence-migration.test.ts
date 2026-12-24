import { expect, test } from "bun:test";

import {
  DISH_GEOMETRY,
  type DishAnalysis,
  type DishCircle,
  type DishOverride,
  dishCoverage,
  dishThumbnail,
  framingDigest,
} from "../src/domain/images/coverage";
import { DEFAULT_MODEL_ANNOTATION } from "../src/domain/models/schema";
import { STANDARD_RECIPE } from "../src/domain/training/recipes";
import {
  experimentDesign,
  upgradeLegacyResults,
} from "../src/server/experiments/public";
import { dishFramingDigest } from "../src/server/images/analysis";
import { DISH_RECIPE_ID } from "../src/server/images/dish-recipe";
import { materializeInferenceDemand } from "../src/server/inference/demand";
import { restoreModelVersion } from "../src/server/models/registry";
import { experimentRecords } from "../src/server/queries/experiment-records";
import { readResult } from "../src/server/queries/read-result";
import { readReadings } from "../src/server/readings/images";
import {
  applyBefore,
  applyFrom,
  applyMigration,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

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
/** `DISH_RECIPE_ID` when 0025 was written. The migration names it, so later recipes leave it alone. */
const RECIPE =
  "e1f614dbf29c61d8d11e925cb9c205a0954f90dcb547337aa49e05175268e783";
const EARLIER_RECIPE = "a".repeat(64);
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

async function addImage(
  db: MigrationDatabase,
  digest: string,
  width = EDGE,
  height = EDGE,
) {
  await db.rows(
    "insert into images(id,width,height,bytes,received_at) values($1,$2,$3,1,now())",
    [digest, width, height],
  );
}

async function before0025() {
  const db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
  await db.rows(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,'Model','["seed","root"]','["seed"]','dish',$2)`,
    [MODEL, DEFAULT_MODEL_ANNOTATION],
  );
  for (const digest of Object.values(digests)) await addImage(db, digest);
  return db;
}

async function addVersion(
  db: MigrationDatabase,
  id: string,
  area: "dish" | "image",
) {
  await db.rows(
    `insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
     values($1,$2,now(),'{}','offline','{}',false)`,
    [`record-${id}`, MODEL],
  );
  await db.rows(
    `insert into model_versions(id,model_id,created_at,source,classes,artifact,weights_key,training_record_id)
     values($1,$2,now(),$3,'["seed","root"]',$4,$5,$6)`,
    [
      id,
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
      {
        kind: "ultralytics",
        digest: "b".repeat(64),
        weights: { digest: "c".repeat(64), bytes: 1 },
        inference: {
          confidence: 0.4,
          imageSize: 768,
          maxDetections: 500,
          endToEnd: false,
          area,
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
      `weights-${id}`,
      `record-${id}`,
    ],
  );
}

const RECORDED_AT = "2026-01-02T00:00:00Z";
const detection = (digest: string, version: string, count: number) => ({
  image: { digest, width: EDGE, height: EDGE },
  producer: { modelVersionId: version },
  instances: Array.from({ length: count }, (_, i) => box(String(i), i)),
});

async function addOutcome(
  db: MigrationDatabase,
  digest: string,
  version: string,
  count = 1,
) {
  await db.rows(
    "insert into inference_outcomes(image_id,model_version_id,document,recorded_at) values($1,$2,$3,$4)",
    [digest, version, detection(digest, version, count), RECORDED_AT],
  );
}

/** A task that succeeded in one attempt, which ended when `addOutcome` recorded its result. */
async function addFinishedTask(
  db: MigrationDatabase,
  digest: string,
  version: string,
  startedAt = "2026-01-01T12:00:00Z",
) {
  await db.rows(
    `insert into inference_tasks(image_id,model_version_id,status,attempt,attempts_in_cycle,created_at,available_at,finished_at)
     values($1,$2,'succeeded',1,1,now(),now(),now())`,
    [digest, version],
  );
  await db.rows(
    `insert into inference_attempts(image_id,model_version_id,attempt,worker_id,session_id,started_at,deadline_at,lease_expires_at,finished_at,status,result_digest)
     values($1,$2,1,'w','s',$3,'2026-01-03',$4,$4,'succeeded','r')`,
    [digest, version, startedAt, RECORDED_AT],
  );
}

async function addRevision(
  db: MigrationDatabase,
  digest: string,
  before: Box[],
  after: Box[],
  complete: boolean,
  createdAt = "2026-01-01T00:00:00Z",
) {
  const id = crypto.randomUUID();
  await db.rows(
    `insert into annotation_revisions(id,image_id,model_id,actor,source,before_complete,complete,ops,delta,created_at)
     values($1,$2,$3,'reviewer','human',false,$4,'[]',$5,$6)`,
    [id, digest, MODEL, complete, { before, after }, createdAt],
  );
  return id;
}

async function addHead(
  db: MigrationDatabase,
  digest: string,
  revision: string,
  instances: Box[],
  complete: boolean,
) {
  await db.rows(
    "insert into annotations(image_id,model_id,document,complete,revision_id,updated_at) values($1,$2,$3,$4,$5,now())",
    [digest, MODEL, annotated(digest, instances), complete, revision],
  );
}

/** Photographs one unit each on a single day, read by the version "dish" when archived. */
async function addExperiment(
  db: MigrationDatabase,
  name: string,
  photos: string[],
  archived: boolean,
) {
  const id = crypto.randomUUID();
  const treatment = crypto.randomUUID();
  const observation = crypto.randomUUID();
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,archived_at,pinned_version_id)
     values($1,$2,'','','','','2026-01-01',now(),$3,$4,$5)`,
    [
      id,
      name,
      MODEL,
      archived ? "2026-02-01T00:00:00Z" : null,
      archived ? "dish" : null,
    ],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
    [id, treatment],
  );
  await db.rows(
    `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at,counted_classes)
     values($1,$2,'2026-01-01','2026-01-08','',now(),'["seed"]')`,
    [id, observation],
  );
  for (const [index, digest] of photos.entries()) {
    const unit = crypto.randomUUID();
    await db.rows(
      "insert into experiment_units(experiment_id,id,code,treatment_id) values($1,$2,$3,$4)",
      [id, unit, `T-${index + 1}`, treatment],
    );
    await db.rows(
      "insert into experiment_observation_images(experiment_id,id,unit_id,observation_id,image_id,filename) values($1,$2,$3,$4,$5,'p.jpg')",
      [id, crypto.randomUUID(), unit, observation, digest],
    );
  }
  return id;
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
    const [previous] = await db.rows(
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
      await db.rows(
        "insert into training_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values('s',$1,$2,'train',$3)",
        [MODEL, image, document],
      );

    await applyMigration(db, MIGRATION);

    expect(
      await db.rows(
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
      await db.rows(
        "select document, tally from annotation_heads where image_id=$1 and complete",
        [digest],
      ),
    ).toEqual([previous]);
    expect(
      await db.rows(
        "select column_name from information_schema.columns where table_name='annotations' order by 1",
      ),
    ).toEqual([
      { column_name: "image_id" },
      { column_name: "model_id" },
      { column_name: "revision_id" },
    ]);
    expect(
      await db.rows(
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

test("0025 never points a snapshot at a revision from after it was taken", async () => {
  const db = await before0025();
  try {
    const before = "2026-01-01T00:00:00Z";
    const taken = "2026-01-02T00:00:00Z";
    const after = "2026-01-03T00:00:00Z";
    const boxes = [box("a", 1)];
    const revise = async (digest: string, complete: boolean, at: string) =>
      addRevision(db, digest, [], boxes, complete, at);
    await revise(digests.manual, true, after);
    // The earlier match wins, although only the later one was confirmed.
    const earlier = await revise(digests.analyzed, false, before);
    await addRevision(db, digests.analyzed, [], [], true, after);
    const simultaneous = await revise(digests.whole, true, taken);
    const photos = [digests.manual, digests.analyzed, digests.whole];
    await db.rows(
      `insert into training_snapshots(id,model_id,created_at,area,classes) values('s',$1,$2,'image','["seed"]')`,
      [MODEL, taken],
    );
    for (const image of photos)
      await db.rows(
        "insert into training_snapshot_images(snapshot_id,model_id,image_id,split,annotation) values('s',$1,$2,'train',$3)",
        [MODEL, image, annotated(image, boxes)],
      );

    await applyMigration(db, MIGRATION);

    expect(
      await db.rows(
        "select image_id, revision_id, annotation from training_snapshot_images order by image_id",
      ),
    ).toEqual([
      {
        image_id: digests.manual,
        revision_id: null,
        annotation: annotated(digests.manual, boxes),
      },
      { image_id: digests.analyzed, revision_id: earlier, annotation: null },
      { image_id: digests.whole, revision_id: simultaneous, annotation: null },
    ]);
  } finally {
    await db.close();
  }
});

/** The next double up or down. */
function beside(value: number, step: 1 | -1) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  view.setBigInt64(0, view.getBigInt64(0) + BigInt(step));
  return view.getFloat64(0);
}

test("0025 frames every stored analysis and override as the application resolves it", async () => {
  const db = await before0025();
  try {
    const cases: {
      width: number;
      height: number;
      dishAnalysis: DishAnalysis | null;
      dishOverride: DishOverride | null;
    }[] = [];
    for (const [width, height] of [
      [1000, 1000],
      [1200, 1201],
      [4032, 3024],
      [8064, 6048],
      [3001, 1999],
      [5000, 7],
    ] as const) {
      const frame = { width, height };
      const { scale, ...thumbnail } = dishThumbnail(frame);
      const short = Math.min(thumbnail.width, thumbnail.height);
      const { minRadiusFraction, maxRadiusFraction, radiusTolerancePixels } =
        DISH_GEOMETRY;
      const least =
        (Math.floor(short * minRadiusFraction) - radiusTolerancePixels) / scale;
      const most =
        (Math.floor(short * maxRadiusFraction) + radiusTolerancePixels) / scale;
      const center = { x: width / 3, y: height / 3 };
      const circles: DishCircle[] = [
        least,
        beside(least, -1),
        beside(least, 1),
        most,
        beside(most, -1),
        beside(most, 1),
        (Math.max(least, 0) + most) / 2,
        width * 10,
      ]
        .filter((radius) => radius > 0)
        .map((radius) => ({ ...center, radius }));
      const valid = { ...center, radius: (Math.max(least, 0) + most) / 2 };
      const analyses: DishAnalysis[] = [
        ...circles.map((circle) => ({ recipe: RECIPE, circle })),
        { recipe: RECIPE, circle: null },
        { recipe: RECIPE, circle: { ...valid, score: 1 } as DishCircle },
        { recipe: EARLIER_RECIPE, circle: valid },
        { recipe: EARLIER_RECIPE, circle: null },
      ];
      for (const dishAnalysis of analyses)
        cases.push({ ...frame, dishAnalysis, dishOverride: null });
      // An override is taken as it is, whatever its radius and whatever the analysis says.
      for (const dishOverride of [
        { kind: "full" },
        { kind: "dish", circle: { ...center, radius: 0.25 } },
        { kind: "dish", circle: valid },
      ] satisfies DishOverride[])
        for (const dishAnalysis of [null, analyses[0]!, analyses.at(-1)!])
          cases.push({ ...frame, dishAnalysis, dishOverride });
    }
    const expected: Record<string, string> = {};
    const stored = cases.map((image, index) => ({
      id: index.toString(16).padStart(64, "0"),
      ...image,
    }));
    for (const { id, dishAnalysis, ...image } of stored)
      expected[id] = dishFramingDigest({
        ...image,
        dishAnalysis: dishAnalysis && {
          ...dishAnalysis,
          recipe:
            dishAnalysis.recipe === RECIPE ? DISH_RECIPE_ID : EARLIER_RECIPE,
        },
      });
    await db.rows(
      `insert into images(id,width,height,bytes,received_at,dish_analysis,dish_override)
       select image->>'id', (image->>'width')::int, (image->>'height')::int, 1, now(),
         nullif(image->'dishAnalysis', 'null'), nullif(image->'dishOverride', 'null')
       from jsonb_array_elements($1::jsonb->'images') as image`,
      [{ images: stored }],
    );

    await applyMigration(db, MIGRATION);

    const keys = await db.rows<{ id: string; key: string }>(
      "select id, dish_framing_digest as key from images where dish_analysis is not null or dish_override is not null",
    );
    expect(Object.fromEntries(keys.map(({ id, key }) => [id, key]))).toEqual(
      expected,
    );
    const whole = Object.values(expected).filter((key) => key === "full");
    expect(whole.length).toBeGreaterThan(20);
    expect(whole.length).toBeLessThan(cases.length - 20);
  } finally {
    await db.close();
  }
});

test("0025 marks every historical dish detection legacy because earlier records never fixed its framing", async () => {
  const db = await before0025();
  try {
    await addVersion(db, "dish", "dish");
    await addVersion(db, "whole", "image");
    const circle = { x: 500, y: 500, radius: 400 };
    const analyze = async (
      digest: string,
      analysis: { recipe: string; circle: DishCircle | null },
      attemptedAt: string,
    ) =>
      db.rows(
        "update images set dish_analysis=$2, dish_analysis_attempted_at=$3 where id=$1",
        [digest, analysis, attemptedAt],
      );
    const early = "2026-01-01T00:00:00Z";
    // Even when analysis started before the attempt, dish_analysis could land after claim time.
    await analyze(digests.analyzed, { recipe: RECIPE, circle }, early);
    await analyze(
      digests.whole,
      { recipe: RECIPE, circle: { ...circle, radius: 4000 } },
      early,
    );
    await analyze(digests.tiny, { recipe: EARLIER_RECIPE, circle }, early);
    await analyze(
      digests.reanalyzed,
      { recipe: RECIPE, circle },
      "2026-01-01T18:00:00Z",
    );
    const read = [
      digests.analyzed,
      digests.whole,
      digests.tiny,
      digests.reanalyzed,
    ];
    for (const digest of read) {
      await addOutcome(db, digest, "dish");
      await addFinishedTask(db, digest, "dish");
      await addOutcome(db, digest, "whole");
    }

    await applyMigration(db, MIGRATION);

    const dishKeys = await db.rows<{ image_id: string; key: string }>(
      "select image_id, framing_digest as key from inference_outcomes where model_version_id='dish'",
    );
    expect(
      Object.fromEntries(dishKeys.map(({ image_id, key }) => [image_id, key])),
    ).toEqual({
      [digests.analyzed]: "legacy",
      [digests.whole]: "legacy",
      [digests.tiny]: "legacy",
      [digests.reanalyzed]: "legacy",
    });
    const wholeKeys = await db.rows<{ key: string }>(
      "select distinct framing_digest as key from inference_outcomes where model_version_id='whole'",
    );
    expect(wholeKeys).toEqual([{ key: "full" }]);
  } finally {
    await db.close();
  }
});

test("0025 does not pass a retired version's detection off as one of a later framing", async () => {
  const db = await before0025();
  try {
    await addVersion(db, "dish", "dish");
    const photo = digests.analyzed;
    const circle = { x: 500, y: 500, radius: 400 };
    await db.rows(
      "update images set dish_analysis=$2, dish_analysis_attempted_at='2026-01-01' where id=$1",
      [photo, { recipe: RECIPE, circle }],
    );
    await addOutcome(db, photo, "dish", 3);
    await addFinishedTask(db, photo, "dish");
    const archived = await addExperiment(db, "Archived", [photo], true);
    const active = await addExperiment(db, "Active", [photo], false);
    await db.rows(
      "update experiments set pinned_version_id='dish' where id=$1",
      [active],
    );
    await db.exec("update model_versions set retired_at=now()");
    // The framing moved on while the version was retired, which used to spare its detection.
    await db.rows("update images set dish_override=$2 where id=$1", [
      photo,
      { kind: "dish", circle: { ...circle, radius: 350 } },
    ]);

    await applyFrom(db, MIGRATION);

    const app = await db.application();
    const cell = async (experiment: string) =>
      (await experimentRecords((await experimentDesign(experiment, app))!, app))
        .images[0]!;
    // What the archived experiment pinned is read from the release the upgrade makes of it.
    await upgradeLegacyResults(app);
    const kept = async () =>
      (await readResult(archived, "live", app))!.result.rows[0]!.cells[0]!
        .image;
    const frozen = { state: "analyzed", detectionTally: { seed: 3 } };
    expect(await kept()).toMatchObject(frozen);
    expect((await cell(active)).detectionTally).toBeNull();

    await restoreModelVersion({ model: MODEL, version: "dish" }, app);
    const reading = await readReadings(
      { modelId: MODEL, digest: photo },
      app,
      "dish",
    );
    expect(reading?.detection).toBeNull();
    expect(await cell(active)).toMatchObject({
      state: "pending",
      detectionTally: null,
    });
    await materializeInferenceDemand(new Date(), app);
    expect(
      await db.rows(
        "select image_id, model_version_id, status, attempt from inference_tasks",
      ),
    ).toEqual([
      {
        image_id: photo,
        model_version_id: "dish",
        status: "queued",
        attempt: 1,
      },
    ]);
    expect(await kept()).toMatchObject(frozen);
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
    await db.rows(
      "update images set dish_override=$2, dish_analysis=$3 where id=$1",
      [
        digests.manual,
        { kind: "dish", circle: tiny },
        { recipe: RECIPE, circle: analyzed },
      ],
    );
    for (const digest of [digests.analyzed, digests.reanalyzed])
      await db.rows(
        "update images set dish_analysis=$2, dish_analysis_attempted_at=$3 where id=$1",
        [
          digest,
          { recipe: RECIPE, circle: analyzed },
          digest === digests.analyzed ? "2026-01-01" : "2026-01-03",
        ],
      );
    await db.rows("update images set dish_analysis=$2 where id=$1", [
      digests.tiny,
      { recipe: RECIPE, circle: null },
    ]);
    await db.rows(
      'update images set dish_override=\'{"kind":"full"}\' where id=$1',
      [digests.whole],
    );
    for (const digest of Object.values(digests)) {
      for (const version of ["dish", "whole", "retired"])
        await addOutcome(db, digest, version);
      for (const version of ["dish", "whole"])
        await addFinishedTask(db, digest, version);
    }
    await db.rows(
      `update inference_tasks set status='queued', attempt=7, attempts_in_cycle=0, finished_at=null, available_at='infinity' where image_id=$1 and model_version_id='dish'`,
      [digests.unframed],
    );

    await applyMigration(db, MIGRATION);

    const automatic = dishCoverage({ width: EDGE, height: EDGE }, analyzed)!;
    const chosen = { ...automatic, circle: tiny };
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
        (await db.rows<{ image_id: string; key: string | null }>(query)).map(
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
    // Historical dish detections never recorded the framing they read, so all take 'legacy'.
    for (const version of ["dish", "retired"])
      expect(new Set(Object.values(await outcomes(version)))).toEqual(
        new Set(["legacy"]),
      );
    expect(new Set(Object.values(await outcomes("whole")))).toEqual(
      new Set(["full"]),
    );
    // Attempts never recorded the dish framing they were given, so none claims one.
    expect(
      await db.rows(
        "select distinct model_version_id, framing_digest, coverage from inference_attempts order by 1",
      ),
    ).toEqual([
      { model_version_id: "dish", framing_digest: "legacy", coverage: null },
      { model_version_id: "whole", framing_digest: "full", coverage: null },
    ]);
    expect(
      await db.rows(
        "select status, attempt, isfinite(available_at) as finite from inference_tasks where image_id=$1 and model_version_id='dish'",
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
    await db.rows(
      'update images set unclear=true, dish_override=\'{"kind":"full"}\' where id=$1',
      [digests.manual],
    );
    await addOutcome(db, digests.manual, "dish", 3);
    const photos = [digests.manual, digests.analyzed, digests.unframed];
    const experiments: Record<string, string> = {};
    for (const name of ["Archived", "Active"]) {
      const id = await addExperiment(db, name, photos, name === "Archived");
      experiments[name] = id;
      const [first] = await db.rows<{ unit: string; observation: string }>(
        `select unit_id as unit, observation_id as observation
         from experiment_observation_images where experiment_id=$1 and image_id=$2`,
        [id, photos[0]],
      );
      const cell = [first!.unit, first!.observation];
      await db.rows(
        "insert into experiment_manual_readings(experiment_id,unit_id,observation_id,tally,recorded_at) values($1,$2,$3,'{\"seed\":1}',now())",
        [id, ...cell],
      );
      await db.rows(
        "insert into experiment_culture_events(experiment_id,id,unit_id,observation_id,type,recorded_at) values($1,$2,$3,$4,'contaminated',now())",
        [id, crypto.randomUUID(), ...cell],
      );
    }

    await applyMigration(db, MIGRATION);

    expect(
      await db.rows(`select experiment_id, image_id, model_id, revision_id, detection, detection_tally, unclear
         from experiment_archived_image_pins order by image_id`),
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
      await db.rows("select framing_digest from inference_outcomes"),
    ).toEqual([{ framing_digest: "legacy" }]);
    for (const table of [
      "experiment_manual_readings",
      "experiment_culture_events",
    ])
      expect(await db.rows(`select recorded_by from ${table}`)).toEqual([
        { recorded_by: null },
        { recorded_by: null },
      ]);

    // Only an archived experiment can hold pins.
    await expect(
      db.rows("update experiments set archived_at=null where id=$1", [
        experiments.Archived,
      ]),
    ).rejects.toThrow();
    await expect(
      db.rows(
        `insert into experiment_archived_image_pins(experiment_id,observation_image_id,model_id,image_id,unclear)
         select experiment_id, id, $2, image_id, false from experiment_observation_images where experiment_id=$1`,
        [experiments.Active, MODEL],
      ),
    ).rejects.toThrow();
    await db.rows(
      "delete from experiment_observation_images where experiment_id=$1",
      [experiments.Archived],
    );
    expect(
      await db.rows("select 1 from experiment_archived_image_pins"),
    ).toEqual([]);
  } finally {
    await db.close();
  }
});

test("0025 preserves archived detection masking when a runnable version's task had failed", async () => {
  const db = await before0025();
  try {
    await addVersion(db, "dish", "dish");
    await addVersion(db, "retired", "dish");
    await db.exec(
      "update model_versions set retired_at=now() where id='retired'",
    );
    await addOutcome(db, digests.manual, "dish", 3);
    await addOutcome(db, digests.analyzed, "dish", 2);
    await addOutcome(db, digests.whole, "retired", 4);
    // A failed task on a runnable pinned version hid the older outcome before 0025.
    await db.rows(
      `insert into inference_tasks(image_id,model_version_id,status,attempt,attempts_in_cycle,created_at,available_at,finished_at,error)
       values($1,'dish','failed',3,3,now(),now(),now(),'oom')`,
      [digests.manual],
    );
    await addFinishedTask(db, digests.analyzed, "dish");
    // A failed task on a retired pinned version did not hide its outcome before 0025.
    await db.rows(
      `insert into inference_tasks(image_id,model_version_id,status,attempt,attempts_in_cycle,created_at,available_at,finished_at,error)
       values($1,'retired','failed',3,3,now(),now(),now(),'oom')`,
      [digests.whole],
    );

    const runnableArchived = await addExperiment(
      db,
      "Runnable Archived",
      [digests.manual, digests.analyzed],
      true,
    );
    const retiredArchived = await addExperiment(
      db,
      "Retired Archived",
      [digests.whole],
      true,
    );
    await db.rows(
      "update experiments set pinned_version_id='retired' where id=$1",
      [retiredArchived],
    );

    await applyMigration(db, MIGRATION);

    expect(
      await db.rows(
        `select experiment_id, image_id, detection_tally
         from experiment_archived_image_pins
         order by experiment_id, image_id`,
      ),
    ).toEqual(
      [
        {
          experiment_id: runnableArchived,
          image_id: digests.manual,
          detection_tally: null,
        },
        {
          experiment_id: runnableArchived,
          image_id: digests.analyzed,
          detection_tally: { seed: 2 },
        },
        {
          experiment_id: retiredArchived,
          image_id: digests.whole,
          detection_tally: { seed: 4 },
        },
      ].sort((a, b) =>
        `${a.experiment_id}:${a.image_id}`.localeCompare(
          `${b.experiment_id}:${b.image_id}`,
        ),
      ),
    );
  } finally {
    await db.close();
  }
});
