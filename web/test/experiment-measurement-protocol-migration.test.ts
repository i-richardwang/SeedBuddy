import { afterEach, expect, test } from "bun:test";

import { sheetRows } from "../src/domain/experiments/sheet";
import { SEED_DETECTOR } from "../src/domain/models/builtins";
import { DEFAULT_MODEL_ANNOTATION } from "../src/domain/models/schema";
import { experimentDesign } from "../src/server/experiments/public";
import { listModels } from "../src/server/models/registry";
import { experimentRecords } from "../src/server/queries/experiment-records";
import {
  applyBefore,
  applyFrom,
  applyMigration,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MIGRATION = "0028_experiment_measurement_protocol";
const SEEDS = SEED_DETECTOR.id;
const VIABLE = ["ungerminated", "germinated", "dead"];
const ROOTS = "roots";

let db: MigrationDatabase;
afterEach(() => db.close());

async function before0028() {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
}

async function addModel(id: string, classes: string[], counted: string[]) {
  await db.rows(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,$1,$2,$3,'image',$4)`,
    [id, classes, counted, DEFAULT_MODEL_ANNOTATION],
  );
}

interface Day {
  on: string;
  counted: string[];
  /** Counted by hand in the experiment's one unit. */
  tally?: Record<string, number>;
}

/** An experiment of one unit, its days inserted in the order given. */
async function addExperiment(
  name: string,
  model: string,
  days: Day[],
  {
    archived = false,
    baseline,
  }: { archived?: boolean; baseline?: string } = {},
) {
  const id = crypto.randomUUID();
  const treatment = crypto.randomUUID();
  const unit = crypto.randomUUID();
  await db.rows(
    `insert into experiments(id,name,plant_material,explant_type,base_medium,notes,inoculated_on,created_at,model_id,archived_at)
     values($1,$2,'Tomato','Seed','Paper','','2026-01-01',now(),$3,$4)`,
    [id, name, model, archived ? "2026-02-01T00:00:00Z" : null],
  );
  await db.rows(
    "insert into experiment_treatments(experiment_id,id,name,note,position) values($1,$2,'T','',1)",
    [id, treatment],
  );
  const observations = new Map<string, string>();
  for (const { on, counted } of days) {
    const observation = crypto.randomUUID();
    observations.set(on, observation);
    await db.rows(
      `insert into experiment_observations(experiment_id,id,inoculated_on,observed_on,note,created_at,counted_classes)
       values($1,$2,'2026-01-01',$3,'kept',now(),$4)`,
      [id, observation, on, counted],
    );
  }
  await db.rows(
    "insert into experiment_units(experiment_id,id,code,treatment_id,baseline_observation_id) values($1,$2,'T-1',$3,$4)",
    [id, unit, treatment, baseline ? observations.get(baseline) : null],
  );
  for (const { on, tally } of days)
    if (tally)
      await db.rows(
        `insert into experiment_manual_readings(experiment_id,unit_id,observation_id,tally,recorded_at)
         values($1,$2,$3,$4,now())`,
        [id, unit, observations.get(on), tally],
      );
  return id;
}

async function measurements() {
  const rows = await db.rows<{ name: string }>(
    `select name, baseline_mode, numerator_classes, denominator_classes, default_initial_count
     from experiments order by name`,
  );
  return Object.fromEntries(rows.map(({ name, ...row }) => [name, row]));
}

function measuredDay(numerator: string[], denominator: string[]) {
  return {
    baseline_mode: "measured_day",
    numerator_classes: numerator,
    denominator_classes: denominator,
    default_initial_count: null,
  };
}

test("0028 reads what every experiment measures out of its first and last days", async () => {
  await before0028();
  await addModel(SEEDS, SEED_DETECTOR.classes, VIABLE);
  await addModel(ROOTS, ["root", "shoot", "callus"], ["root", "shoot"]);

  await addExperiment("no day, seeds", SEEDS, []);
  await addExperiment("no day, roots", ROOTS, []);
  await addExperiment("one day, seeds", SEEDS, [
    { on: "2026-01-02", counted: VIABLE },
  ]);
  // Not what the model came with, so somebody meant each of these.
  await addExperiment("one day, seeds, own choice", SEEDS, [
    { on: "2026-01-02", counted: ["germinated", "dead"] },
  ]);
  await addExperiment("one day, seeds, own choice of the rest", SEEDS, [
    { on: "2026-01-02", counted: ["ungerminated", "dead"] },
  ]);
  await addExperiment("one day, seeds, every class", SEEDS, [
    { on: "2026-01-02", counted: SEED_DETECTOR.classes },
  ]);
  await addExperiment("one day, seeds, one class", SEEDS, [
    { on: "2026-01-02", counted: ["dead"] },
  ]);
  await addExperiment("one day, roots", ROOTS, [
    { on: "2026-01-02", counted: ["callus", "root"] },
  ]);
  // Recorded out of order: the dates say which day came first.
  await addExperiment("many days, seeds", SEEDS, [
    { on: "2026-01-14", counted: ["germinated"] },
    { on: "2026-01-02", counted: VIABLE },
    { on: "2026-01-07", counted: ["germinated", "dead"] },
  ]);
  await addExperiment("many days, one meaning", SEEDS, [
    { on: "2026-01-02", counted: VIABLE },
    { on: "2026-01-07", counted: VIABLE },
  ]);
  await addExperiment("many days, roots", ROOTS, [
    { on: "2026-01-02", counted: ["root", "shoot"] },
    { on: "2026-01-07", counted: ["shoot"] },
  ]);
  await addExperiment(
    "archived, seeds",
    SEEDS,
    [
      { on: "2026-01-07", counted: ["germinated"] },
      { on: "2026-01-02", counted: ["ungerminated"] },
    ],
    { archived: true },
  );
  await addExperiment("archived, no day", ROOTS, [], { archived: true });

  await applyMigration(db, MIGRATION);

  expect(await measurements()).toEqual({
    "no day, seeds": measuredDay(["germinated"], VIABLE),
    "no day, roots": measuredDay(["root", "shoot"], ["root", "shoot"]),
    "one day, seeds": measuredDay(["germinated"], VIABLE),
    "one day, seeds, own choice": measuredDay(
      ["germinated", "dead"],
      ["germinated", "dead"],
    ),
    "one day, seeds, own choice of the rest": measuredDay(
      ["ungerminated", "dead"],
      ["ungerminated", "dead"],
    ),
    "one day, seeds, every class": measuredDay(
      SEED_DETECTOR.classes,
      SEED_DETECTOR.classes,
    ),
    "one day, seeds, one class": measuredDay(["dead"], ["dead"]),
    "one day, roots": measuredDay(["callus", "root"], ["callus", "root"]),
    "many days, seeds": measuredDay(["germinated"], VIABLE),
    "many days, one meaning": measuredDay(VIABLE, VIABLE),
    "many days, roots": measuredDay(["shoot"], ["root", "shoot"]),
    "archived, seeds": measuredDay(["germinated"], ["ungerminated"]),
    "archived, no day": measuredDay(["root", "shoot"], ["root", "shoot"]),
  });
  expect(
    await db.rows(
      "select id, numerator_classes, denominator_classes from models order by id",
    ),
  ).toEqual([
    {
      id: ROOTS,
      numerator_classes: ["root", "shoot"],
      denominator_classes: ["root", "shoot"],
    },
    {
      id: SEEDS,
      numerator_classes: ["germinated"],
      denominator_classes: VIABLE,
    },
  ]);
  expect(
    await db.rows(
      `select table_name from information_schema.columns
       where table_schema = 'public' and column_name = 'counted_classes'`,
    ),
  ).toEqual([]);
  expect(
    await db.rows("select distinct initial_count from experiment_units"),
  ).toEqual([{ initial_count: null }]);
});

test("0028 keeps a seed model that never told germination apart on its own classes", async () => {
  await before0028();
  await addModel(SEEDS, ["seed", "debris"], ["seed"]);
  await addExperiment("no day", SEEDS, []);
  await addExperiment("one day", SEEDS, [
    { on: "2026-01-02", counted: ["seed", "debris"] },
  ]);

  await applyMigration(db, MIGRATION);

  expect(await measurements()).toEqual({
    "no day": measuredDay(["seed"], ["seed"]),
    "one day": measuredDay(["seed", "debris"], ["seed", "debris"]),
  });
});

test("0028 leaves days, counts and chosen baselines as they were, and the application reads them", async () => {
  await before0028();
  await addModel(SEEDS, SEED_DETECTOR.classes, VIABLE);
  const days: Day[] = [
    {
      on: "2026-01-14",
      counted: ["germinated"],
      tally: { germinated: 40 },
    },
    {
      on: "2026-01-02",
      counted: VIABLE,
      tally: { ungerminated: 40, germinated: 5, dead: 5 },
    },
    {
      on: "2026-01-07",
      counted: ["germinated"],
      tally: { ungerminated: 25, germinated: 20, dead: 5, empty: 2 },
    },
  ];
  const shared = await addExperiment("Shared baseline", SEEDS, days);
  const own = await addExperiment("Own baseline", SEEDS, days, {
    baseline: "2026-01-07",
    archived: true,
  });
  // Since 0029 a count is read through the view over its revisions.
  const facts = async (counts: string) => ({
    days: await db.rows(
      `select experiment_id, id, observed_on::text, note, created_at
       from experiment_observations order by experiment_id, observed_on`,
    ),
    units: await db.rows(
      `select experiment_id, id, code, treatment_id, baseline_observation_id
       from experiment_units order by experiment_id`,
    ),
    counts: await db.rows(
      `select experiment_id, unit_id, observation_id, tally, recorded_at
       from ${counts} order by experiment_id, observation_id`,
    ),
  });
  const before = await facts("experiment_manual_readings");

  await applyFrom(db, MIGRATION);

  expect(await facts("manual_reading_heads")).toEqual(before);
  const app = await db.application();
  expect((await listModels(app)).find(({ id }) => id === SEEDS)).toMatchObject({
    numeratorClasses: ["germinated"],
    denominatorClasses: VIABLE,
  });
  const cells = async (experiment: string) => {
    const design = await experimentDesign(experiment, app);
    const [row] = sheetRows(await experimentRecords(design!, app));
    return row!.cells.map(({ reading, denominator, rate }) => [
      reading?.count,
      denominator?.count ?? null,
      rate,
    ]);
  };
  // A baseline day and the days before it have nothing to divide by.
  expect(await cells(shared)).toEqual([
    [5, null, null],
    [20, 50, 0.4],
    [40, 50, 0.8],
  ]);
  expect(await cells(own)).toEqual([
    [5, null, null],
    [20, null, null],
    [40, 50, 0.8],
  ]);
});

test("0028 holds every experiment to the fields of its one baseline mode", async () => {
  await before0028();
  await addModel(SEEDS, SEED_DETECTOR.classes, VIABLE);
  const id = await addExperiment("Protocol", SEEDS, []);
  await applyMigration(db, MIGRATION);

  const set = (
    mode: string,
    numerator: unknown,
    denominator: unknown,
    initial: number | null,
  ) =>
    db.rows(
      `update experiments set baseline_mode=$2, numerator_classes=$3,
         denominator_classes=$4, default_initial_count=$5 where id=$1`,
      [id, mode, numerator, denominator, initial],
    );
  const germinated = ["germinated"];
  await set("measured_day", germinated, ["dead"], null);
  await set("fixed_count", germinated, null, 50);
  await set("same_day", germinated, VIABLE, null);

  const refused: Parameters<typeof set>[] = [
    ["measured_day", germinated, null, null],
    ["measured_day", germinated, [], null],
    ["measured_day", germinated, VIABLE, 50],
    ["measured_day", [], VIABLE, null],
    ["fixed_count", germinated, null, null],
    ["fixed_count", germinated, null, 0],
    ["fixed_count", germinated, VIABLE, 50],
    ["same_day", germinated, null, null],
    ["same_day", germinated, ["ungerminated"], null],
    ["same_day", germinated, VIABLE, 50],
    ["by_eye", germinated, VIABLE, null],
  ];
  for (const values of refused)
    await expect(set(...values), JSON.stringify(values)).rejects.toThrow(
      /experiments_(measurement|numerator_classes)_check/,
    );

  const plate = (count: number | null) =>
    db.rows("update experiment_units set initial_count=$1", [count]);
  await plate(48);
  await plate(null);
  await expect(plate(0)).rejects.toThrow(
    "experiment_units_initial_count_check",
  );
});
