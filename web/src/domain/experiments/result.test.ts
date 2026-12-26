import { describe, expect, test } from "bun:test";

import type { ExperimentRecords, Unit } from "./read-model";
import {
  diffResults,
  experimentResult,
  isSameResult,
  type ResultDiff,
  type ResultTable,
  type ResultValue,
  resultDiffSchema,
  resultTable,
} from "./result";
import type { Treatment } from "./schema";
import {
  counted,
  event,
  fixedCount,
  measuredDay,
  observation,
  photograph,
  records,
  sameDay,
} from "./testing";

const [sown, grown] = [observation(1), observation(2)];
const treatment = (
  name: string,
  position: number,
  overrides: Partial<Treatment> = {},
): Treatment => ({
  id: name.toLowerCase(),
  name,
  factor: null,
  note: "",
  position,
  ...overrides,
});
const control = treatment("Control", 1);
const treated = treatment("Treated", 2, {
  factor: { name: "GA3", level: "0", unit: "mg/L" },
});

const unit = (id: string, overrides: Partial<Unit> = {}): Unit => ({
  id,
  code: id.toUpperCase(),
  treatment: control.id,
  events: [],
  baseline: null,
  initialCount: null,
  ...overrides,
});

const REVISION = "0b6f6f0a-7d1c-4b7e-9a51-1f1f4c1d2e3f";
const read = (ungerminated: number, germinated: number) => ({
  detectionTally: { ungerminated, germinated },
});

const base = records({
  effectiveVersionId: "v1",
  treatments: [control, treated],
  units: [unit("a"), unit("b"), unit("c", { treatment: treated.id })],
  observations: [sown, grown],
  images: [
    photograph("a", sown, read(10, 0)),
    photograph("b", sown, read(10, 0)),
    photograph("c", sown, read(10, 0)),
    photograph("a", grown, read(5, 5)),
    photograph("b", grown, read(3, 7)),
    photograph("c", grown, read(2, 8)),
  ],
});

const diffOf = (before: ExperimentRecords, after: ExperimentRecords) =>
  diffResults(experimentResult(before), experimentResult(after));
const changed = (overrides: Partial<ExperimentRecords>) =>
  diffOf(base, records({ ...base, ...overrides }));

const replaced = (id: string, overrides: object) =>
  base.images.map((image) =>
    image.id === id ? { ...image, ...overrides } : image,
  );

/** What changed, cell by cell. */
const kinds = (cells: ResultDiff["cells"]) =>
  Object.fromEntries(
    cells.map(({ unit, observation, kinds }) => [
      `${unit.code} ${observation.id}`,
      kinds,
    ]),
  );

test("a result does not differ from itself, whatever order it is listed in", () => {
  const diff = changed({
    units: [...base.units].reverse(),
    images: [...base.images].reverse(),
  });
  expect(isSameResult(diff)).toBe(true);
  expect(diff).toEqual({
    rateKind: { before: "rate", after: "rate" },
    conditions: [],
    subjects: [],
    statistics: [],
    cells: [],
    evidence: [],
  });
});

describe("the classes of the model, whose columns the table has", () => {
  const classes = base.model.classes;
  test.each([
    ["one more, though nothing counts it", [...classes, "mouldy"], []],
    // Every photograph has a count of it, on the side that has the column.
    [
      "one less",
      classes.slice(0, -1),
      base.images.map(() => ["classes" as const]),
    ],
    ["the same in another order", [...classes].reverse(), []],
  ])("%s", (_, others, cells) => {
    const other = records({
      ...base,
      model: { ...base.model, classes: others },
    });
    for (const [before, after] of [
      [base, other],
      [other, base],
    ] as const) {
      const diff = diffOf(before, after);
      expect(isSameResult(diff)).toBe(false);
      expect(diff).toMatchObject({ evidence: [], statistics: [] });
      expect(diff.cells.map(({ kinds }) => kinds)).toEqual(cells);
      expect(diff.conditions).toEqual([
        {
          scope: "experiment",
          field: "model_classes",
          subjects: [],
          before: before.model.classes.join(";"),
          after: after.model.classes.join(";"),
        },
      ]);
    }
  });
});

describe("a condition changed with every count left as it was", () => {
  const condition = (diff: ResultDiff) => {
    expect(isSameResult(diff)).toBe(false);
    expect(diff.cells).toEqual([]);
    return diff.conditions;
  };

  test("the day of an observation", () => {
    expect(
      condition(
        changed({
          observations: [sown, { ...grown, observedOn: "2026-09-05" }],
        }),
      ),
    ).toEqual([
      {
        scope: "observation",
        field: "observation_date",
        subjects: [{ id: grown.id, label: "2026-09-05" }],
        before: "2026-09-02",
        after: "2026-09-05",
      },
    ]);
  });

  test("the start date", () => {
    expect(
      condition(
        changed({
          experiment: { ...base.experiment, inoculatedOn: "2026-08-03" },
        }),
      ),
    ).toEqual([
      {
        scope: "experiment",
        field: "inoculated_on",
        subjects: [],
        before: "2026-08-01",
        after: "2026-08-03",
      },
    ]);
  });

  test("the dose", () => {
    expect(
      condition(
        changed({
          treatments: [
            control,
            { ...treated, factor: { ...treated.factor!, level: "10" } },
          ],
        }),
      ),
    ).toEqual([
      {
        scope: "treatment",
        field: "factor_level",
        subjects: [{ id: "treated", label: "Treated" }],
        before: "0",
        after: "10",
      },
    ]);
  });

  test("the code of a dish", () => {
    expect(
      condition(
        changed({ units: [unit("a", { code: "X" }), ...base.units.slice(1)] }),
      ),
    ).toEqual([
      {
        scope: "unit",
        field: "unit_code",
        subjects: [{ id: "a", label: "X" }],
        before: "A",
        after: "X",
      },
    ]);
  });
});

describe("a changed reading", () => {
  test("shows both sides, and the statistics it moves", () => {
    const manual = counted("a", grown, { ungerminated: 4, germinated: 6 });
    const diff = changed({ manualReadings: [manual] });
    expect(diff.cells).toEqual([
      {
        unit: { id: "a", code: "A" },
        observation: { id: grown.id, observedOn: grown.observedOn },
        kinds: ["count", "rate", "source", "manual", "classes"],
        before: {
          count: 5,
          denominator: 10,
          rate: 0.5,
          source: "detection",
          exclusion: null,
        },
        after: {
          count: 6,
          denominator: 10,
          rate: 0.6,
          source: "manual",
          exclusion: null,
        },
      },
    ]);
    expect(
      diff.statistics.map(({ treatment, observation, before, after }) => [
        treatment.name,
        observation.id,
        before.count?.mean,
        after.count?.mean,
      ]),
    ).toEqual([["Control", grown.id, 6, 6.5]]);
    expect(isSameResult(diff)).toBe(false);
  });

  test("moves the rates that divide by it", () => {
    const diff = changed({ images: replaced("a-day-1", read(20, 0)) });
    expect(kinds(diff.cells)).toEqual({
      "A day-1": ["classes"],
      "A day-2": ["denominator", "rate"],
    });
    expect(diff.cells[1]!.after.rate).toBe(0.25);
  });

  test("read again to the same number changes the evidence and no number", () => {
    const manual = counted("a", grown, { ungerminated: 5, germinated: 5 });
    const released = { ...base, manualReadings: [manual] };
    const again = diffOf(released, {
      ...released,
      manualReadings: [{ ...manual, revisionId: REVISION }],
    });
    expect(again.cells).toEqual([]);
    expect(again.statistics).toEqual([]);
    expect(kinds(again.evidence)).toEqual({ "A day-2": ["manual"] });
    expect(isSameResult(again)).toBe(false);

    const elsewhere = { version: "v2", digest: "b".repeat(64) };
    for (const [overrides, kind] of [
      [{ digest: elsewhere.digest }, "photograph"],
      [{ detectionVersionId: elsewhere.version }, "detection"],
      [{ framingDigest: "circle" }, "detection"],
      [{ dish: { x: 5, y: 5, radius: 4 } }, "dish"],
    ] as const) {
      const diff = changed({ images: replaced("a-day-2", overrides) });
      expect(diff.cells).toEqual([]);
      expect(kinds(diff.evidence)).toEqual({ "A day-2": [kind] });
    }
  });

  test("a detection somebody confirmed changes its source", () => {
    const diff = changed({
      images: replaced("b-day-2", {
        state: "reviewed",
        annotationTally: { ungerminated: 3, germinated: 7 },
        annotationRevisionId: REVISION,
      }),
    });
    expect(kinds(diff.cells)).toEqual({ "B day-2": ["source", "annotation"] });
    expect(diff.statistics).toEqual([]);
  });
});

test("exclusions that appear, change and go away say so on both sides", () => {
  const unclear = { ...base, images: replaced("a-day-2", { unclear: true }) };
  const contaminated = {
    ...base,
    units: [
      unit("a", { events: [event("contaminated", grown)] }),
      ...base.units.slice(1),
    ],
  };
  const reasons = (diff: ResultDiff) =>
    diff.cells.map(({ before, after, kinds }) => [
      before.exclusion?.reason ?? null,
      after.exclusion?.reason ?? null,
      kinds,
    ]);
  expect(reasons(diffOf(base, unclear))).toEqual([
    [null, "unclear", ["rate", "exclusion", "unclear"]],
  ]);
  expect(reasons(diffOf(unclear, base))).toEqual([
    ["unclear", null, ["rate", "exclusion", "unclear"]],
  ]);
  expect(reasons(diffOf(unclear, contaminated))).toEqual([
    ["unclear", "event", ["exclusion", "unclear", "events"]],
  ]);
});

test("another measurement is a changed condition, and names the rates on each side", () => {
  const diff = changed({
    effectiveVersionId: "v2",
    experiment: {
      ...base.experiment,
      countsUnclear: true,
      measurement: sameDay(),
    },
  });
  expect(diff.rateKind).toEqual({
    before: "rate",
    after: "visible_proportion",
  });
  expect(
    diff.conditions.map(({ field, before, after }) => [field, before, after]),
  ).toEqual([
    ["effective_version_id", "v1", "v2"],
    ["baseline_mode", "measured_day", "same_day"],
    ["counts_unclear", false, true],
  ]);
});

test("units, days and treatments on one side only are named, and what they held is lost or gained", () => {
  const next = observation(3);
  const diff = changed({
    treatments: [control],
    units: [unit("a"), unit("d")],
    observations: [sown, grown, next],
    images: [
      ...base.images.filter((image) => image.unit === "a"),
      photograph("d", next, read(1, 9)),
    ],
  });
  expect(
    diff.subjects.map(({ scope, change, label }) => [scope, change, label]),
  ).toEqual([
    ["treatment", "removed", "Treated"],
    ["observation", "added", next.observedOn],
    ["unit", "added", "D"],
    ["unit", "removed", "B"],
    ["unit", "removed", "C"],
  ]);
  // A cell nothing was recorded in says no more than its unit and day do.
  expect(Object.keys(kinds(diff.cells))).toEqual([
    "D day-3",
    "B day-1",
    "B day-2",
    "C day-1",
    "C day-2",
  ]);
  expect(
    diff.statistics.map(({ treatment, observation, before, after }) => [
      treatment.name,
      observation.id,
      before.count?.n ?? 0,
      after.count?.n ?? 0,
    ]),
  ).toEqual([
    ["Control", "day-1", 2, 1],
    ["Control", "day-2", 2, 1],
    ["Control", "day-3", 0, 1],
    ["Treated", "day-1", 1, 0],
    ["Treated", "day-2", 1, 0],
  ]);
});

test("a unit moved to another treatment is one condition, and moves both means", () => {
  const diff = changed({
    units: [unit("a", { treatment: treated.id }), ...base.units.slice(1)],
  });
  expect(diff.conditions).toEqual([
    {
      scope: "unit",
      field: "treatment_id",
      subjects: [{ id: "a", label: "A" }],
      before: "Control",
      after: "Treated",
    },
  ]);
  expect(diff.cells).toEqual([]);
  expect(diff.statistics).toHaveLength(4);
});

test("a change made alike to many subjects is said once", () => {
  const diff = diffOf(
    { ...base },
    records({
      ...base,
      experiment: {
        ...base.experiment,
        measurement: measuredDay(["ungerminated"]),
      },
    }),
  );
  expect(
    diff.conditions.map(({ field, subjects }) => [field, subjects.length]),
  ).toEqual([["numerator_classes", 2]]);
});

describe("comparing results when one or both sides have no observations", () => {
  test("surviving treatments and units are not marked removed, and their condition changes are reported", () => {
    const emptyObservations = records({
      ...base,
      effectiveVersionId: "v2",
      experiment: {
        ...base.experiment,
        name: "Renamed",
        countsUnclear: true,
        notes: "Cleared days",
        measurement: sameDay(),
      },
      treatments: [
        control,
        {
          ...treated,
          name: "Treated v2",
          factor: { name: "GA3", level: "10", unit: "mg/L" },
        },
      ],
      units: [
        unit("a", { code: "A-renamed" }),
        unit("b", { treatment: treated.id }),
        unit("c", { treatment: treated.id }),
      ],
      observations: [],
      images: [],
      manualReadings: [],
    });

    const diff = diffOf(base, emptyObservations);
    expect(isSameResult(diff)).toBe(false);
    expect(
      diff.subjects.map(({ scope, change, label }) => [scope, change, label]),
    ).toEqual([
      ["observation", "removed", sown.observedOn],
      ["observation", "removed", grown.observedOn],
    ]);
    expect(
      diff.conditions.map(({ scope, field, before, after }) => [
        scope,
        field,
        before,
        after,
      ]),
    ).toEqual([
      ["experiment", "experiment_name", "Experiment", "Renamed"],
      ["experiment", "experiment_note", "", "Cleared days"],
      ["experiment", "effective_version_id", "v1", "v2"],
      ["experiment", "baseline_mode", "measured_day", "same_day"],
      ["experiment", "counts_unclear", false, true],
      ["treatment", "treatment", "Treated", "Treated v2"],
      ["treatment", "factor_level", "0", "10"],
      ["unit", "unit_code", "A", "A-renamed"],
      ["unit", "treatment_id", "Control", "Treated v2"],
    ]);

    const reverse = diffOf(emptyObservations, base);
    expect(
      reverse.subjects.map(({ scope, change, label }) => [
        scope,
        change,
        label,
      ]),
    ).toEqual([
      ["observation", "added", sown.observedOn],
      ["observation", "added", grown.observedOn],
    ]);
  });

  test("two 0-observation results detect experiment, treatment, and unit condition changes", () => {
    const emptyBefore = records({
      ...base,
      observations: [],
      images: [],
      manualReadings: [],
    });
    expect(isSameResult(diffOf(emptyBefore, emptyBefore))).toBe(true);

    const emptyAfter = records({
      ...emptyBefore,
      experiment: { ...emptyBefore.experiment, name: "After" },
      treatments: [control, { ...treated, note: "Revised" }],
      units: [unit("a", { code: "A-2" }), ...emptyBefore.units.slice(1)],
    });
    const diff = diffOf(emptyBefore, emptyAfter);
    expect(isSameResult(diff)).toBe(false);
    expect(diff.subjects).toEqual([]);
    expect(
      diff.conditions.map(({ scope, field, before, after }) => [
        scope,
        field,
        before,
        after,
      ]),
    ).toEqual([
      ["experiment", "experiment_name", "Experiment", "After"],
      ["treatment", "treatment_note", "", "Revised"],
      ["unit", "unit_code", "A", "A-2"],
    ]);
  });
});

/** A repeatable stream of numbers in [0, 1). */
function stream(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

type Choose = <T>(items: readonly T[]) => T;
type Edit = (source: ExperimentRecords, pick: Choose) => ExperimentRecords;

const one = <T>(
  items: readonly T[],
  pick: Choose,
  change: (item: T) => T,
): T[] => {
  if (items.length === 0) return [];
  const chosen = pick(items);
  return items.map((item) => (item === chosen ? change(item) : item));
};
const without = <T>(items: readonly T[], pick: Choose): T[] => {
  const chosen = items.length > 0 ? pick(items) : null;
  return items.filter((item) => item !== chosen);
};
const setting =
  (change: Partial<ExperimentRecords["experiment"]>): Edit =>
  (source) => ({
    ...source,
    experiment: { ...source.experiment, ...change },
  });
const image =
  (...changes: Partial<ExperimentRecords["images"][number]>[]): Edit =>
  (source, pick) => ({
    ...source,
    images: one(source.images, pick, (item) => ({ ...item, ...pick(changes) })),
  });
const dish =
  (...changes: Partial<Unit>[]): Edit =>
  (source, pick) => ({
    ...source,
    units: one(source.units, pick, (item) => ({ ...item, ...pick(changes) })),
  });
const group =
  (...changes: Partial<Treatment>[]): Edit =>
  (source, pick) => ({
    ...source,
    treatments: one(source.treatments, pick, (item) => ({
      ...item,
      ...pick(changes),
    })),
  });

const classes =
  (change: (classes: string[]) => string[]): Edit =>
  (source) => ({
    ...source,
    model: { ...source.model, classes: change(source.model.classes) },
  });

/** Everything a result can be made to say otherwise, and some things it never says. */
const EDITS: readonly Edit[] = [
  classes((all) => [...new Set([...all, "mouldy"])]),
  classes((all) => all.filter((name) => name !== "mouldy")),
  classes((all) => all.filter((name) => name !== "empty")),
  classes((all) => [...all].reverse()),
  setting({ name: "Renamed" }),
  setting({ plantMaterial: "Col-0" }),
  setting({ explantType: "Seeds" }),
  setting({ baseMedium: "MS" }),
  setting({ notes: "Checked twice" }),
  setting({ inoculatedOn: "2026-08-02" }),
  setting({ countsUnclear: true }),
  setting({ archivedAt: "2026-10-01T00:00:00.000Z", pinnedVersionId: "v1" }),
  setting({ measurement: measuredDay(["germinated", "dead"]) }),
  setting({ measurement: measuredDay(["germinated"], ["ungerminated"]) }),
  setting({ measurement: sameDay() }),
  setting({ measurement: fixedCount(10) }),
  setting({ measurement: fixedCount(12) }),
  (source) => ({ ...source, effectiveVersionId: "v2" }),
  (source) => ({ ...source, defaultVersionId: "v9" }),
  group(
    { name: "Other" },
    { note: "Second batch" },
    { factor: { name: "GA3", level: "10", unit: "mg/L" } },
    { factor: { name: "ABA", level: "0", unit: "mg/L" } },
    { factor: null },
    { position: 7 },
  ),
  dish(
    { code: "Z" },
    { treatment: treated.id },
    { treatment: control.id },
    { baseline: grown.id },
    { initialCount: 11 },
    { events: [event("contaminated", grown)] },
    { events: [event("harvested", grown)] },
    { events: [event("nonviable", sown)] },
  ),
  (source, pick) => ({
    ...source,
    observations: one(source.observations, pick, (day) => ({
      ...day,
      ...pick([{ note: "Cloudy" }, { hasRecords: false }]),
    })),
  }),
  (source) => ({
    ...source,
    observations: source.observations.map((day) =>
      day.id === grown.id ? { ...day, observedOn: "2026-09-07" } : day,
    ),
  }),
  image(
    { unclear: true },
    { digest: "b".repeat(64) },
    { filename: "other.jpg" },
    { hasPendingAi: true },
    { uncertainty: { boxes: 9, lowConfidenceCount: 5, minScore: 0.3 } },
    { detectionTally: { ungerminated: 5, germinated: 5 } },
    { detectionTally: { ungerminated: 1, germinated: 9, dead: 1 } },
    { detectionTally: null, state: "unread" },
    { detectionClasses: ["germinated"] },
    { detectionVersionId: "v2" },
    { framingDigest: "circle" },
    { dish: { x: 4, y: 4, radius: 3 } },
    {
      annotationTally: { ungerminated: 5, germinated: 5 },
      annotationRevisionId: REVISION,
      state: "reviewed",
    },
  ),
  (source, pick) => ({ ...source, images: without(source.images, pick) }),
  (source, pick) => {
    const { id } = pick(source.units);
    const day = pick(source.observations).id;
    return {
      ...source,
      manualReadings: [
        ...source.manualReadings.filter(
          (item) => item.unit !== id || item.observation !== day,
        ),
        {
          ...counted(
            id,
            day,
            pick<Record<string, number>>([
              { ungerminated: 5, germinated: 5 },
              { ungerminated: 10, germinated: 0 },
              { germinated: 4 },
              { empty: 2 },
            ]),
          ),
          revisionId: pick([REVISION, REVISION.replace("0b", "0c")]),
        },
      ],
    };
  },
  (source) =>
    source.units.some(({ id }) => id === "e")
      ? source
      : { ...source, units: [...source.units, unit("e")] },
  (source, pick) => {
    const units = without(source.units, pick);
    const stays = ({ unit }: { unit: string }) =>
      units.some(({ id }) => id === unit);
    return units.length === 0
      ? source
      : {
          ...source,
          units,
          images: source.images.filter(stays),
          manualReadings: source.manualReadings.filter(stays),
        };
  },
  (source) =>
    source.observations.length > 2
      ? source
      : { ...source, observations: [...source.observations, observation(3)] },
  (source) =>
    source.treatments.length > 2
      ? source
      : { ...source, treatments: [...source.treatments, treatment("New", 3)] },
  (source) => ({ ...source, units: [...source.units].reverse() }),
];

/** The exported table, whatever order its rows come in. */
function exported({ columns, rows }: ResultTable) {
  const at = (row: ResultValue[], name: string) => row[columns.indexOf(name)];
  const key = (row: ResultValue[]) =>
    `${at(row, "unit_id")}:${at(row, "observation_id")}`;
  return {
    columns,
    rows: [...rows].sort((a, b) => key(a).localeCompare(key(b))),
  };
}

test("two results are the same exactly when their exported tables are", () => {
  const random = stream(20261223);
  const pick: Choose = (items) => items[Math.floor(random() * items.length)]!;
  const edited = (source: ExperimentRecords) => {
    let result = source;
    for (let left = Math.floor(random() * 3); left >= 0; left--)
      result = records(pick(EDITS)(result, pick));
    return result;
  };
  const seen = { same: 0, other: 0 };
  let current = base;
  for (let round = 0; round < 3000; round++) {
    // Now and then from the start again, so that neither side drifts into emptiness.
    if (round % 6 === 0) current = base;
    const next = edited(current);
    const [before, after] = [current, next].map((side) =>
      experimentResult(side),
    ) as [
      ReturnType<typeof experimentResult>,
      ReturnType<typeof experimentResult>,
    ];
    const diff = diffResults(before, after);
    const same = Bun.deepEquals(
      exported(resultTable(before)),
      exported(resultTable(after)),
    );
    if (isSameResult(diff) !== same)
      throw new Error(
        `Round ${round}: the tables are ${same ? "equal" : "different"}, the comparison says ${JSON.stringify(diff)}`,
      );
    // Statistics follow from the table, so equal tables have equal ones.
    if (same) expect(diff.statistics).toEqual([]);
    expect(isSameResult(diffResults(after, before))).toBe(same);
    seen[same ? "same" : "other"]++;
    current = next;
  }
  // Both answers were put to the test.
  expect(seen.same).toBeGreaterThan(200);
  expect(seen.other).toBeGreaterThan(1000);
});

test("a comparison fits its own schema", () => {
  const ids = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const day = { ...sown, id: ids(1) };
  const source = records({
    ...base,
    treatments: [{ ...control, id: ids(2) }],
    units: [unit(ids(3), { treatment: ids(2), code: "A" })],
    observations: [day],
    images: [photograph(ids(3), day, read(10, 0))],
  });
  const diff = diffOf(source, {
    ...source,
    images: [photograph(ids(3), day, read(4, 6))],
    treatments: [{ ...control, id: ids(2), name: "Other" }],
  });
  expect(resultDiffSchema.parse(diff)).toEqual(diff);
  expect(diff.cells).toHaveLength(1);
});
