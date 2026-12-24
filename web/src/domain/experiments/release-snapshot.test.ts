import { expect, test } from "bun:test";

import { readReleaseSnapshot, toReleaseSnapshot } from "./release-snapshot";
import stored from "./release-snapshot.v1.json";
import { resultTable } from "./result";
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
  // Comparisons average again, so today's rule has to agree with what was stored.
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
