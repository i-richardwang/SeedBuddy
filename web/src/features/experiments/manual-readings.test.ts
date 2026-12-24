import { describe, expect, test } from "bun:test";

import type { ManualReading } from "../../domain/experiments/schema";
import {
  canWithdraw,
  type ManualReadingDraft,
  manualReadingEntries,
  overtakenRows,
  reloadedDrafts,
  setWithdrawn,
  shownNumber,
  typeNumber,
} from "./manual-readings";

const CLASSES = ["ungerminated", "germinated"];

/** A unit's row in the form, with the count it had when the form read it. */
function row(
  unit: string,
  tally: ManualReading["tally"] | null = null,
  revisionId = `revision-of-${unit}`,
) {
  return {
    unit: { id: unit, code: unit },
    manual: tally && {
      unit,
      observation: "day0",
      tally,
      recordedAt: "2026-09-01T00:00:00.000Z",
      revisionId,
      number: 1,
      recordedBy: null,
    },
  };
}

type Row = ReturnType<typeof row>;
type Drafts = ReadonlyMap<string, ManualReadingDraft>;
const NONE: Drafts = new Map();

/** Types numbers into a unit's row, class by class. */
function typed(
  drafts: Drafts,
  unit: Row,
  numbers: Record<string, number | null>,
): Drafts {
  return Object.entries(numbers).reduce<Drafts>(
    (next, [name, value]) => typeNumber(next, unit, name, value),
    drafts,
  );
}

describe("what the form shows", () => {
  const counted = row("A1", { germinated: 2 });

  test("the count a unit has, and nothing for a class it never gave", () => {
    expect(shownNumber(NONE, counted, "germinated")).toBe(2);
    expect(shownNumber(NONE, counted, "ungerminated")).toBeNull();
    expect(shownNumber(NONE, row("A2"), "germinated")).toBeNull();
    expect(canWithdraw(NONE, counted)).toBe(true);
    expect(canWithdraw(NONE, row("A2"))).toBe(false);
  });

  test("what was typed over it, an emptied class included", () => {
    const drafts = typed(NONE, counted, { germinated: null, ungerminated: 4 });
    expect(shownNumber(drafts, counted, "germinated")).toBeNull();
    expect(shownNumber(drafts, counted, "ungerminated")).toBe(4);
  });

  test("nothing while its count is to be withdrawn, and what was typed once it is kept", () => {
    const withdrawn = setWithdrawn(
      typed(NONE, counted, { germinated: 5 }),
      counted,
      true,
    );
    expect(shownNumber(withdrawn, counted, "germinated")).toBeNull();
    const kept = setWithdrawn(withdrawn, counted, false);
    expect(shownNumber(kept, counted, "germinated")).toBe(5);
  });
});

describe("what the form records", () => {
  const a1 = row("A1", { ungerminated: 18, germinated: 2 });
  const a2 = row("A2", { ungerminated: 20, germinated: 0 });
  const a3 = row("A3");

  test("a unit filled in is counted, one emptied withdraws its count, and each names what it replaces", () => {
    let drafts = typed(NONE, a1, { ungerminated: 17, germinated: 3 });
    drafts = typed(drafts, a2, { ungerminated: null, germinated: null });
    drafts = typed(drafts, a3, { ungerminated: 19, germinated: 1 });
    expect(manualReadingEntries(CLASSES, drafts)).toEqual({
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
    let drafts = typed(NONE, a1, { germinated: 5 });
    drafts = typed(drafts, a1, { germinated: 2 });
    drafts = typed(drafts, a3, { germinated: 5 });
    drafts = typed(drafts, a3, { germinated: null });
    expect(manualReadingEntries(CLASSES, drafts)).toEqual({
      entries: [],
      incomplete: [],
    });
  });

  test("a unit filled in part is named rather than counted", () => {
    const drafts = typed(NONE, a3, { ungerminated: 19 });
    expect(manualReadingEntries(CLASSES, drafts)).toEqual({
      entries: [],
      incomplete: ["A3"],
    });
  });

  test("a class the day no longer counts keeps the number the count gave it", () => {
    const drafts = typed(NONE, a1, { germinated: 5 });
    expect(manualReadingEntries(["germinated"], drafts)).toEqual({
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
    const cleared = setWithdrawn(NONE, a1, true);
    expect(manualReadingEntries(CLASSES, cleared).entries).toEqual([
      { unit: "A1", tally: null, expectedRevisionId: "revision-of-A1" },
    ]);
    expect(
      manualReadingEntries(CLASSES, setWithdrawn(cleared, a1, false)),
    ).toEqual({ entries: [], incomplete: [] });
  });
});

describe("counts entered before the measurement changed", () => {
  // Counted as germinated; the experiment has since moved to counting ungerminated seeds.
  const counted = row("A1", { germinated: 6 });

  test("numbers typed and taken back out leave a count of other classes alone", () => {
    let drafts = typed(NONE, counted, { ungerminated: 3 });
    drafts = typed(drafts, counted, { ungerminated: null });
    expect(manualReadingEntries(["ungerminated"], drafts)).toEqual({
      entries: [],
      incomplete: [],
    });
  });

  test("emptying what is shown never takes the classes out of sight with it", () => {
    const wider = row("A1", { germinated: 6, dead: 1 });
    const emptied = typed(NONE, wider, { germinated: null });
    expect(manualReadingEntries(["germinated"], emptied)).toEqual({
      entries: [],
      incomplete: ["A1"],
    });
    expect(
      manualReadingEntries(["germinated"], setWithdrawn(emptied, wider, true)),
    ).toEqual({
      entries: [
        { unit: "A1", tally: null, expectedRevisionId: "revision-of-A1" },
      ],
      incomplete: [],
    });
  });
});

describe("a count someone else changes while it is being edited", () => {
  const mine = row("A1", { ungerminated: 1, germinated: 1 }, "R1");
  const theirs = row("A1", { ungerminated: 1, germinated: 9 }, "R2");

  test.each([
    ["withdrawn", setWithdrawn(NONE, mine, true), null],
    [
      "typed over",
      typed(NONE, mine, { germinated: 4 }),
      { ungerminated: 1, germinated: 4 },
    ],
  ])(
    "one %s goes on naming the count it was started on",
    (_, started, tally) => {
      expect(overtakenRows(started, [mine])).toEqual([]);
      expect(overtakenRows(started, [theirs])).toEqual([theirs]);
      expect(manualReadingEntries(CLASSES, started).entries).toEqual([
        { unit: "A1", tally, expectedRevisionId: "R1" },
      ]);
      // Going on with it beside their count changes neither what it names nor what it was made from.
      const further = typed(started, theirs, { germinated: 5 });
      expect(manualReadingEntries(CLASSES, further).entries).toEqual([
        {
          unit: "A1",
          tally: { ungerminated: 1, germinated: 5 },
          expectedRevisionId: "R1",
        },
      ]);
    },
  );

  test("one entered where there was none is not taken for a change to theirs", () => {
    const started = typed(NONE, row("A1"), { ungerminated: 3, germinated: 2 });
    expect(overtakenRows(started, [theirs])).toEqual([theirs]);
    expect(canWithdraw(started, theirs)).toBe(false);
    expect(manualReadingEntries(CLASSES, started).entries).toEqual([
      {
        unit: "A1",
        tally: { ungerminated: 3, germinated: 2 },
        expectedRevisionId: null,
      },
    ]);
  });

  test("one of a count they withdrew goes on naming it", () => {
    const started = typed(NONE, mine, { germinated: 4 });
    expect(overtakenRows(started, [row("A1")])).toEqual([row("A1")]);
    expect(manualReadingEntries(CLASSES, started).entries).toMatchObject([
      { expectedRevisionId: "R1" },
    ]);
  });

  test("only asking for the latest counts starts it over, and nothing else with it", () => {
    const a2 = row("A2", { ungerminated: 18, germinated: 2 });
    const gone = row("A3", { ungerminated: 5, germinated: 5 });
    let drafts = setWithdrawn(NONE, mine, true);
    drafts = typed(drafts, a2, { ungerminated: 17, germinated: 3 });
    drafts = typed(drafts, gone, { germinated: 6 });
    const reloaded = reloadedDrafts(drafts, [theirs, a2]);
    expect([...reloaded.keys()]).toEqual(["A2"]);
    expect(shownNumber(reloaded, theirs, "germinated")).toBe(9);
    expect(
      manualReadingEntries(CLASSES, setWithdrawn(reloaded, theirs, true))
        .entries,
    ).toEqual([
      {
        unit: "A2",
        tally: { ungerminated: 17, germinated: 3 },
        expectedRevisionId: "revision-of-A2",
      },
      { unit: "A1", tally: null, expectedRevisionId: "R2" },
    ]);
  });
});
