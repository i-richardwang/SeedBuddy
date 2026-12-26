import { expect, test } from "bun:test";

import { readReleaseSnapshot, toReleaseSnapshot } from "./release-snapshot";
import stored from "./release-snapshot.v1.json";
import {
  diffResults,
  type ExperimentResult,
  isSameResult,
  resultTable,
} from "./result";
import { resultSummary, summaryCell } from "./summary";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TREATMENT, SOWN, GROWN] = [uuid(2), uuid(3), uuid(4)];

/**
 * The file is a release as version 1 stored it. Releases are never rewritten, so it must go on reading,
 * and to the same numbers, for as long as the product does. A failure here is fixed by a new schema
 * version and a reader for this one, never by editing the file.
 */
test("a version 1 release still reads, and to the numbers it was published with", () => {
  const result = readReleaseSnapshot(stored);
  expect(toReleaseSnapshot(result) as unknown).toEqual(stored);

  expect(summaryCell(result.summary, TREATMENT, SOWN)).toMatchObject({
    count: { n: 3, mean: 10 },
    rate: null,
  });
  const grown = summaryCell(result.summary, TREATMENT, GROWN)!;
  // 40 of 50 reviewed and 30 of 50 by hand. The third unit is contaminated.
  expect(grown.count).toMatchObject({ n: 2, mean: 35 });
  expect(grown.rate!.n).toBe(2);
  expect(grown.rate!.mean).toBeCloseTo(0.7);
  expect(grown.rate!.sd).toBeCloseTo(Math.SQRT2 / 10);
  // Current summary rules still reproduce the stored fixture summary.
  expect(resultSummary(result.design, result.rows)).toEqual(result.summary);
});

test("a version 1 release still exports the table it was published with", () => {
  const { columns, rows } = resultTable(readReleaseSnapshot(stored));
  const table = rows.map((row) =>
    Object.fromEntries(columns.map((name, index) => [name, row[index]])),
  );
  const shown = [
    "unit_code",
    "observation_date",
    "numerator_count",
    "denominator_count",
    "reading_source",
    "exclusion_reason",
    "class_ungerminated",
  ];
  expect(table.map((row) => shown.map((name) => row[name]))).toEqual([
    ["A-1", "2026-09-01", 10, null, "detection", null, 40],
    ["A-1", "2026-09-08", 40, 50, "review", null, 10],
    ["A-1", "2026-09-15", 35, 50, "detection", null, 15],
    ["A-2", "2026-09-01", 10, null, "detection", null, 40],
    ["A-2", "2026-09-08", 30, 50, "manual", null, 20],
    ["A-2", "2026-09-15", null, 50, null, "unclear", null],
    ["A-3", "2026-09-01", 10, null, "detection", null, 40],
    ["A-3", "2026-09-08", 10, 50, "detection", "contaminated", 40],
    ["A-3", "2026-09-15", null, 50, null, "contaminated", null],
  ]);
});

test("a stored release of another shape is refused rather than guessed at", () => {
  for (const other of [
    { ...stored, schemaVersion: 2 },
    { ...stored, extra: true },
    { ...stored, rows: undefined },
    { ...stored, design: { ...stored.design, extra: true } },
  ])
    expect(() => readReleaseSnapshot(other)).toThrow();
});

test("a stored rate that alone says otherwise is a difference", () => {
  const [before, after] = [
    readReleaseSnapshot(stored),
    readReleaseSnapshot(stored),
  ];
  const cell = after.rows[0]!.cells[1]!;
  expect(cell.rate).toBe(0.8);
  cell.rate = 0.75;
  after.summary = resultSummary(after.design, after.rows);
  const diff = diffResults(before, after);
  expect(isSameResult(diff)).toBe(false);
  expect(diff.cells).toMatchObject([
    {
      unit: { code: "A-1" },
      kinds: ["rate"],
      before: { count: 40, denominator: 50, rate: 0.8 },
      after: { count: 40, denominator: 50, rate: 0.75 },
    },
  ]);
  expect(diff.statistics).toMatchObject([
    { observation: { observedOn: "2026-09-08" } },
  ]);
});

test("diffResults compares stored summaries directly even when recomputed values agree", () => {
  const [before, after] = [
    readReleaseSnapshot(stored),
    readReleaseSnapshot(stored),
  ];
  const grown = summaryCell(after.summary, TREATMENT, GROWN)!;
  grown.count = { ...grown.count!, mean: 36 };
  const diff = diffResults(before, after);
  expect(isSameResult(diff)).toBe(false);
  expect(diff.cells).toEqual([]);
  expect(diff.statistics).toMatchObject([
    {
      treatment: { id: TREATMENT },
      observation: { id: GROWN, observedOn: "2026-09-08" },
      before: { count: { mean: 35 } },
      after: { count: { mean: 36 } },
    },
  ]);
});

test("reading a stored version 1 release clears composition changes between days that counted different classes", () => {
  const preUpgrade = structuredClone(stored);
  preUpgrade.design.observations[0]!.numeratorClasses = [
    "ungerminated",
    "germinated",
    "dead",
  ];
  expect(preUpgrade.summary.cells[1]!.compositionChange.count).not.toBeNull();
  expect(preUpgrade.summary.cells[2]!.compositionChange.count).not.toBeNull();

  const hydrated = readReleaseSnapshot(preUpgrade);
  expect(
    summaryCell(hydrated.summary, TREATMENT, GROWN)!.compositionChange,
  ).toEqual({ count: null, rate: null });
  expect(
    summaryCell(hydrated.summary, TREATMENT, uuid(8))!.compositionChange,
  ).toEqual(preUpgrade.summary.cells[2]!.compositionChange);
});

/** Copies of the stored release that each say one thing otherwise, by where they say it. */
function* saidOtherwise(): Generator<[string, ExperimentResult]> {
  const other = (value: unknown): unknown[] => {
    if (value === null) return [0.5, 1, "other", uuid(99)];
    if (typeof value === "number") return [value + 1, value + 0.125, null];
    if (typeof value === "boolean") return [!value];
    if (typeof value === "string")
      return [`${value}?`, uuid(99), "2026-09-09", "manual", null];
    return [null];
  };
  function* places(
    value: unknown,
    path: string[],
  ): Generator<[string[], unknown]> {
    yield [path, value];
    if (value && typeof value === "object")
      for (const [key, item] of Object.entries(value))
        yield* places(item, [...path, key]);
  }
  for (const [path, value] of places(stored, []))
    for (const [index, item] of (path.length ? other(value) : []).entries()) {
      const copy = structuredClone(stored) as unknown as Record<string, never>;
      const parent = path
        .slice(0, -1)
        .reduce<Record<string, never>>((node, key) => node[key]!, copy);
      parent[path.at(-1)!] = item as never;
      try {
        yield [`${path.join(".")}#${index}`, readReleaseSnapshot(copy)];
      } catch {
        // Not a release version 1 could have stored.
      }
    }
}

function storedStatistics(result: ExperimentResult) {
  const stat = (
    value: { n: number; mean: number; sd: number | null } | null | undefined,
  ) => (value ? { n: value.n, mean: value.mean, sd: value.sd } : null);
  return Object.fromEntries(
    result.design.treatments.flatMap((treatment) =>
      result.design.observations.map((day) => {
        const cell = summaryCell(result.summary, treatment.id, day.id);
        return [
          `${treatment.id}:${day.id}`,
          { count: stat(cell?.count), rate: stat(cell?.rate) },
        ];
      }),
    ),
  );
}

test("whatever one stored value says otherwise, results are the same exactly when their tables and stored statistics are", () => {
  const before = readReleaseSnapshot(stored);
  const beforeStats = storedStatistics(before);
  const answers = { same: 0, other: [] as string[] };
  for (const [place, after] of saidOtherwise()) {
    // Only results of one experiment are ever compared.
    if (after.design.experiment.id !== before.design.experiment.id) continue;
    let exported: ReturnType<typeof resultTable>;
    try {
      exported = resultTable(after);
    } catch {
      // It names a treatment or an observation the release does not have.
      continue;
    }
    const same =
      Bun.deepEquals(exported, resultTable(before)) &&
      Bun.deepEquals(storedStatistics(after), beforeStats);
    for (const diff of [diffResults(before, after), diffResults(after, before)])
      if (isSameResult(diff) !== same)
        throw new Error(
          `${place}: the tables and statistics are ${same ? "equal" : "different"}, the comparison says ${JSON.stringify(diff)}`,
        );
    if (same) answers.same++;
    else answers.other.push(place);
  }
  // Both answers were put to the test, and the rate and stored summary among them.
  expect(answers.same).toBeGreaterThan(100);
  expect(answers.other.length).toBeGreaterThan(300);
  expect(answers.other.some((place) => place.includes(".rate#"))).toBe(true);
  expect(answers.other.some((place) => place.startsWith("summary."))).toBe(
    true,
  );
});
