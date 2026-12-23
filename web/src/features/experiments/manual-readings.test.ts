import { describe, expect, test } from "bun:test";

import type { ManualReading } from "../../domain/experiments/schema";
import {
  manualReadingDraft,
  manualReadingDrafts,
  manualReadingEntries,
  reloadedDrafts,
} from "./manual-readings";

const CLASSES = ["ungerminated", "germinated"];

function held(unit: string, tally: ManualReading["tally"]): ManualReading {
  return {
    unit,
    observation: "day0",
    tally,
    recordedAt: "2026-09-01T00:00:00.000Z",
    revisionId: `revision-of-${unit}`,
  };
}

describe("what the form opens with", () => {
  test("the count a unit already has, class by class", () => {
    expect(
      manualReadingDraft(
        CLASSES,
        held("A1", { ungerminated: 18, germinated: 2 }),
      ),
    ).toEqual({ ungerminated: 18, germinated: 2 });
  });

  test("nothing for a unit without one, or for a class its count never gave", () => {
    expect(manualReadingDraft(CLASSES, null)).toEqual({
      ungerminated: null,
      germinated: null,
    });
    expect(manualReadingDraft(CLASSES, held("A1", { germinated: 2 }))).toEqual({
      ungerminated: null,
      germinated: 2,
    });
  });
});

describe("what the form records", () => {
  const existing = new Map([
    ["A1", held("A1", { ungerminated: 18, germinated: 2 })],
    ["A2", held("A2", { ungerminated: 20, germinated: 0 })],
  ]);

  test("a unit filled in is counted, one emptied withdraws its count, and each names what it replaces", () => {
    const drafts = new Map([
      ["A1", { ungerminated: 17, germinated: 3 }],
      ["A2", { ungerminated: null, germinated: null }],
      ["A3", { ungerminated: 19, germinated: 1 }],
    ]);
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

  test("a unit left as it was, or never counted and left empty, records nothing", () => {
    const drafts = new Map([
      ["A1", { ungerminated: 18, germinated: 2 }],
      ["A3", { ungerminated: null, germinated: null }],
    ]);
    expect(manualReadingEntries(CLASSES, drafts, existing)).toEqual({
      entries: [],
      incomplete: [],
    });
  });

  test("a unit filled in part is named rather than counted", () => {
    const drafts = new Map([["A3", { ungerminated: 19, germinated: null }]]);
    expect(manualReadingEntries(CLASSES, drafts, existing)).toEqual({
      entries: [],
      incomplete: ["A3"],
    });
  });

  test("a class the day no longer counts keeps the number the count gave it", () => {
    const drafts = new Map([["A1", { germinated: 5 }]]);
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
});

test("reading the counts again starts over only the units someone else has changed", () => {
  const row = (unit: string, manual: ManualReading | null) => ({
    unit: { id: unit, code: unit },
    manual,
    photographed: null,
  });
  const a1 = held("A1", { ungerminated: 18, germinated: 2 });
  const before = [row("A1", a1), row("A2", null), row("A3", null)];
  const drafts = new Map([
    ...manualReadingDrafts(CLASSES, before),
    ["A1", { ungerminated: 17, germinated: 3 }] as const,
    ["A2", { ungerminated: 9, germinated: 1 }] as const,
  ]);
  const theirs = held("A2", { ungerminated: 8, germinated: 2 });
  // Nobody was entering A3, yet its empty draft would now withdraw what someone else counted.
  const others = held("A3", { ungerminated: 5, germinated: 5 });
  const after = [row("A1", a1), row("A2", theirs), row("A3", others)];
  const reloaded = reloadedDrafts(CLASSES, drafts, before, after);
  expect(Object.fromEntries(reloaded)).toEqual({
    A1: { ungerminated: 17, germinated: 3 },
    A2: theirs.tally,
    A3: others.tally,
  });
  expect(
    manualReadingEntries(
      CLASSES,
      reloaded,
      new Map([a1, theirs, others].map((manual) => [manual.unit, manual])),
    ).entries,
  ).toEqual([
    {
      unit: "A1",
      tally: { ungerminated: 17, germinated: 3 },
      expectedRevisionId: a1.revisionId,
    },
  ]);
});
