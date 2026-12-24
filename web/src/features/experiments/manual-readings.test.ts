import { describe, expect, test } from "bun:test";

import type { ManualReading } from "../../domain/experiments/schema";
import {
  draftNumber,
  type ManualReadingDraft,
  manualReadingEntries,
  reloadedDrafts,
  setWithdrawn,
  typeNumber,
} from "./manual-readings";

const CLASSES = ["ungerminated", "germinated"];

function held(unit: string, tally: ManualReading["tally"]): ManualReading {
  return {
    unit,
    observation: "day0",
    tally,
    recordedAt: "2026-09-01T00:00:00.000Z",
    revisionId: `revision-of-${unit}`,
    number: 1,
    recordedBy: null,
  };
}

function counts(...readings: ManualReading[]) {
  return new Map(readings.map((reading) => [reading.unit, reading]));
}

type Drafts = ReadonlyMap<string, ManualReadingDraft>;
const NONE: Drafts = new Map();

/** Types numbers into a unit's row, class by class. */
function typed(
  drafts: Drafts,
  unit: string,
  numbers: Record<string, number | null>,
): Drafts {
  return Object.entries(numbers).reduce<Drafts>(
    (next, [name, value]) => typeNumber(next, unit, name, value),
    drafts,
  );
}

describe("what the form shows", () => {
  const manual = held("A1", { germinated: 2 });

  test("the count a unit has, and nothing for a class it never gave", () => {
    expect(draftNumber("germinated", undefined, manual)).toBe(2);
    expect(draftNumber("ungerminated", undefined, manual)).toBeNull();
    expect(draftNumber("germinated", undefined, null)).toBeNull();
  });

  test("what was typed over it, an emptied class included", () => {
    const drafts = typed(NONE, "A1", { germinated: null, ungerminated: 4 });
    expect(draftNumber("germinated", drafts.get("A1"), manual)).toBeNull();
    expect(draftNumber("ungerminated", drafts.get("A1"), manual)).toBe(4);
  });

  test("nothing while its count is to be withdrawn, and what was typed once it is kept", () => {
    const withdrawn = setWithdrawn(
      typed(NONE, "A1", { germinated: 5 }),
      "A1",
      true,
    );
    expect(draftNumber("germinated", withdrawn.get("A1"), manual)).toBeNull();
    const kept = setWithdrawn(withdrawn, "A1", false);
    expect(draftNumber("germinated", kept.get("A1"), manual)).toBe(5);
  });
});

describe("what the form records", () => {
  const existing = counts(
    held("A1", { ungerminated: 18, germinated: 2 }),
    held("A2", { ungerminated: 20, germinated: 0 }),
  );

  test("a unit filled in is counted, one emptied withdraws its count, and each names what it replaces", () => {
    let drafts = typed(NONE, "A1", { ungerminated: 17, germinated: 3 });
    drafts = typed(drafts, "A2", { ungerminated: null, germinated: null });
    drafts = typed(drafts, "A3", { ungerminated: 19, germinated: 1 });
    expect(manualReadingEntries(CLASSES, drafts, existing)).toEqual({
      entries: [
        {
          unit: "A1",
          tally: { ungerminated: 17, germinated: 3 },
          expectedRevisionId: "revision-of-A1",
        },
        { unit: "A2", tally: null, expectedRevisionId: "revision-of-A2" },
        {
          unit: "A3",
          tally: { ungerminated: 19, germinated: 1 },
          expectedRevisionId: null,
        },
      ],
      incomplete: [],
    });
  });

  test("a unit left alone, typed back to what it was, or never counted and emptied records nothing", () => {
    let drafts = typed(NONE, "A1", { germinated: 5 });
    drafts = typed(drafts, "A1", { germinated: 2 });
    drafts = typed(drafts, "A3", { germinated: 5 });
    drafts = typed(drafts, "A3", { germinated: null });
    expect(manualReadingEntries(CLASSES, drafts, existing)).toEqual({
      entries: [],
      incomplete: [],
    });
  });

  test("a unit filled in part is named rather than counted", () => {
    const drafts = typed(NONE, "A3", { ungerminated: 19 });
    expect(manualReadingEntries(CLASSES, drafts, existing)).toEqual({
      entries: [],
      incomplete: ["A3"],
    });
  });

  test("a class the day no longer counts keeps the number the count gave it", () => {
    const drafts = typed(NONE, "A1", { germinated: 5 });
    expect(manualReadingEntries(["germinated"], drafts, existing)).toEqual({
      entries: [
        {
          unit: "A1",
          tally: { ungerminated: 18, germinated: 5 },
          expectedRevisionId: "revision-of-A1",
        },
      ],
      incomplete: [],
    });
  });

  test("clearing a unit withdraws its count until it is kept after all", () => {
    const cleared = setWithdrawn(NONE, "A1", true);
    expect(manualReadingEntries(CLASSES, cleared, existing).entries).toEqual([
      { unit: "A1", tally: null, expectedRevisionId: "revision-of-A1" },
    ]);
    expect(
      manualReadingEntries(
        CLASSES,
        setWithdrawn(cleared, "A1", false),
        existing,
      ),
    ).toEqual({ entries: [], incomplete: [] });
  });
});

describe("counts entered before the measurement changed", () => {
  test("classes the form no longer shows are not taken for a withdrawal", () => {
    // Counted as germinated; the experiment has since moved to counting ungerminated seeds.
    const existing = counts(held("A1", { germinated: 6 }));
    const drafts = typed(NONE, "A2", { ungerminated: 4 });
    expect(manualReadingEntries(["ungerminated"], drafts, existing)).toEqual({
      entries: [
        { unit: "A2", tally: { ungerminated: 4 }, expectedRevisionId: null },
      ],
      incomplete: [],
    });
  });

  test("a count giving only some of the classes shown holds up no other unit", () => {
    const existing = counts(held("A1", { germinated: 6 }));
    const drafts = typed(NONE, "A2", { ungerminated: 4, germinated: 1 });
    const checked = manualReadingEntries(CLASSES, drafts, existing);
    expect(checked.incomplete).toEqual([]);
    expect(checked.entries.map(({ unit }) => unit)).toEqual(["A2"]);
  });

  test("numbers typed and taken back out leave a count of other classes alone", () => {
    const existing = counts(held("A1", { germinated: 6 }));
    let drafts = typed(NONE, "A1", { ungerminated: 3 });
    drafts = typed(drafts, "A1", { ungerminated: null });
    expect(manualReadingEntries(["ungerminated"], drafts, existing)).toEqual({
      entries: [],
      incomplete: [],
    });
  });

  test("emptying what is shown never takes the classes out of sight with it", () => {
    const existing = counts(held("A1", { germinated: 6, dead: 1 }));
    const emptied = typed(NONE, "A1", { germinated: null });
    expect(manualReadingEntries(["germinated"], emptied, existing)).toEqual({
      entries: [],
      incomplete: ["A1"],
    });
    expect(
      manualReadingEntries(
        ["germinated"],
        setWithdrawn(emptied, "A1", true),
        existing,
      ),
    ).toEqual({
      entries: [
        { unit: "A1", tally: null, expectedRevisionId: "revision-of-A1" },
      ],
      incomplete: [],
    });
  });
});

test("reading the counts again starts over only the units someone else has changed", () => {
  const row = (unit: string, manual: ManualReading | null) => ({
    unit: { id: unit, code: unit },
    manual,
    photographed: null,
  });
  const a1 = held("A1", { ungerminated: 18, germinated: 2 });
  const a4 = held("A4", { ungerminated: 1, germinated: 1 });
  const theirs = held("A2", { ungerminated: 8, germinated: 2 });
  const recounted = { ...a4, revisionId: "a-later-revision" };
  let drafts = typed(NONE, "A1", { ungerminated: 17, germinated: 3 });
  drafts = typed(drafts, "A2", { ungerminated: 9, germinated: 1 });
  drafts = setWithdrawn(drafts, "A4", true);
  const reloaded = reloadedDrafts(
    drafts,
    [row("A1", a1), row("A2", null), row("A4", a4)],
    [row("A1", a1), row("A2", theirs), row("A4", recounted)],
  );
  expect([...reloaded.keys()]).toEqual(["A1"]);
  expect(
    manualReadingEntries(CLASSES, reloaded, counts(a1, theirs, recounted))
      .entries,
  ).toEqual([
    {
      unit: "A1",
      tally: { ungerminated: 17, germinated: 3 },
      expectedRevisionId: a1.revisionId,
    },
  ]);
});
