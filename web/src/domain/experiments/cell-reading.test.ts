import { describe, expect, test } from "bun:test";

import {
  cellReading,
  cellReadingFromImage,
  countChange,
  observationCells,
  unansweredClasses,
  unfoundClasses,
} from "./cell-reading";
import type { Counting } from "./measurement";
import {
  photograph as cell,
  counted,
  measuredDay,
  observation,
  unitReading,
} from "./testing";

const unreviewed = (count: number) => ({
  count,
  source: "detection" as const,
});

const over = (...classes: string[]): Counting => ({
  classes,
  answers: classes,
});
const SOWN = over("ungerminated", "germinated");
const GERMINATED = over("germinated");
const everySeed = measuredDay(["ungerminated", "germinated"]);

describe("what a cell reads", () => {
  const day0 = observation(1);

  test("a measurement of every class counts the whole tally", () => {
    const cells = observationCells(
      [
        cell("dish", day0.id, {
          detectionTally: { ungerminated: 12, germinated: 8 },
        }),
      ],
      [],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toEqual(unreviewed(20));
  });

  test("only the classes the measurement counts, on any day", () => {
    const day7 = observation(2);
    const cells = observationCells(
      [
        cell("dish", day7.id, {
          annotationTally: { ungerminated: 3, germinated: 15 },
        }),
      ],
      [],
    );
    expect(unitReading(cells, "dish", day7)).toEqual({
      count: 15,
      source: "review",
    });
  });

  test("a review replaces the AI's suggestion and the detection under it", () => {
    const cells = observationCells(
      [
        cell("dish", day0.id, {
          detectionTally: { ungerminated: 19 },
          hasPendingAi: true,
          annotationTally: { ungerminated: 20 },
        }),
      ],
      [],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toEqual({
      count: 20,
      source: "review",
    });
  });

  test("pending AI suggestions leave detection counts in effect", () => {
    const cells = observationCells(
      [
        cell("dish", day0.id, {
          detectionTally: { ungerminated: 19 },
          hasPendingAi: true,
        }),
      ],
      [],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toEqual({
      count: 19,
      source: "detection",
    });
  });

  test("a photograph not yet counted, or none, reads nothing", () => {
    const cells = observationCells([cell("dish", day0.id)], []);
    expect(unitReading(cells, "dish", day0, everySeed)).toBeNull();
    expect(unitReading(cells, "other", day0, everySeed)).toBeNull();
  });
});

describe("what a count entered by hand reads", () => {
  const day0 = observation(1);
  const day7 = observation(2);

  test("a unit counted by hand reads that count, with no photograph at all", () => {
    const cells = observationCells(
      [],
      [counted("dish", day7.id, { germinated: 14 })],
    );
    expect(unitReading(cells, "dish", day7)).toEqual({
      count: 14,
      source: "manual",
    });
  });

  test("a person's count outranks every reading of the photograph", () => {
    const cells = observationCells(
      [
        cell("dish", day0.id, {
          detectionTally: { ungerminated: 19 },
          hasPendingAi: true,
          annotationTally: { ungerminated: 20 },
        }),
      ],
      [counted("dish", day0.id, { ungerminated: 18, germinated: 0 })],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toEqual({
      count: 18,
      source: "manual",
    });
    expect(cells.get("dish:day-1")?.image).not.toBeNull();
  });

  test("the classes the measurement counts, out of all the count names", () => {
    const cells = observationCells(
      [],
      [counted("dish", day7.id, { ungerminated: 3, germinated: 14 })],
    );
    expect(unitReading(cells, "dish", day7)).toEqual({
      count: 14,
      source: "manual",
    });
  });

  test("a class the measurement counts and the count never gave is unanswered, not zero", () => {
    const cells = observationCells(
      [],
      [counted("dish", day0.id, { germinated: 14 })],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toBeNull();
  });

  test("where the count is unanswered, the photograph reads instead", () => {
    const cells = observationCells(
      [cell("dish", day0.id, { detectionTally: { ungerminated: 19 } })],
      [counted("dish", day0.id, { germinated: 14 })],
    );
    expect(unitReading(cells, "dish", day0, everySeed)).toEqual(unreviewed(19));
  });

  test("a cell nobody photographed or counted reads nothing", () => {
    expect(cellReading(null, GERMINATED)).toBeNull();
    expect(cellReading({ image: null, manual: null }, GERMINATED)).toBeNull();
  });
});

describe("what a day's photograph reads", () => {
  test("the classes asked for, from the best reading it has", () => {
    const day7 = observation(2);
    const image = cell("dish", day7.id, {
      detectionTally: { ungerminated: 4, germinated: 9 },
      hasPendingAi: true,
    });
    expect(cellReadingFromImage(image, GERMINATED)).toEqual({
      count: 9,
      source: "detection",
    });
  });

  test("nothing without a photograph or a reading of it", () => {
    expect(cellReadingFromImage(null, SOWN)).toBeNull();
    const unread = cell("dish", "day-1");
    expect(cellReadingFromImage(unread, SOWN)).toBeNull();
  });
});

describe("how a unit's count changed between two days", () => {
  const day0 = observation(1);
  const day7 = observation(2);
  const before = cell("dish", day0.id, {
    annotationTally: { ungerminated: 20, germinated: 2 },
  });
  const after = cell("dish", day7.id, {
    detectionTally: { ungerminated: 6, germinated: 15 },
  });

  test("the later count less the earlier, whoever read each", () => {
    expect(
      countChange(
        { image: before, manual: null },
        { image: after, manual: null },
        measuredDay(),
      ),
    ).toBe(13);
    expect(
      countChange(
        { image: after, manual: null },
        { image: before, manual: null },
        measuredDay(),
      ),
    ).toBe(-13);
  });

  test("nothing while either day has no reading", () => {
    expect(
      countChange(
        { image: null, manual: null },
        { image: after, manual: null },
        measuredDay(),
      ),
    ).toBeNull();
  });

  test("a day counted by hand changes from one read from a photograph", () => {
    expect(
      countChange(
        { image: before, manual: null },
        {
          image: null,
          manual: counted("dish", day7.id, { germinated: 17 }),
        },
        measuredDay(),
      ),
    ).toBe(15);
  });
});

describe("what a number could not tell apart", () => {
  const day0 = observation(1);
  const detection = {
    detectionTally: { ungerminated: 12 },
    detectionClasses: ["ungerminated", "germinated"],
  };

  test("a number read by a version names the classes that version does not find", () => {
    expect(
      cellReadingFromImage(cell("dish", day0.id, detection), SOWN),
    ).toEqual({ count: 12, source: "detection" });
  });

  test("a missing counted class invalidates the whole photo reading", () => {
    expect(
      cellReadingFromImage(
        cell("dish", day0.id, detection),
        over("ungerminated", "empty"),
      ),
    ).toBeNull();
  });

  test("only confirmed annotations and manual counts override detector class limits", () => {
    const pending = cell("dish", day0.id, {
      ...detection,
      hasPendingAi: true,
    });
    const reviewed = cell("dish", day0.id, {
      ...detection,
      annotationTally: { ungerminated: 10, empty: 1 },
    });
    expect(cellReadingFromImage(pending, SOWN)).toEqual({
      count: 12,
      source: "detection",
    });
    expect(cellReadingFromImage(reviewed, SOWN)).toEqual({
      count: 10,
      source: "review",
    });
    const byHand = counted("dish", day0.id, { ungerminated: 9, germinated: 0 });
    expect(
      cellReading(
        { image: cell("dish", day0.id, detection), manual: byHand },
        SOWN,
      ),
    ).toEqual({ count: 9, source: "manual" });
  });
});

test("a sum may ask a source to answer for more classes than it adds up", () => {
  const visible: Counting = {
    classes: ["germinated"],
    answers: ["ungerminated", "germinated"],
  };
  const image = cell("dish", "day-1", {
    detectionTally: { germinated: 8 },
    detectionClasses: ["germinated"],
  });
  expect(unfoundClasses(image, visible)).toEqual(["ungerminated"]);
  expect(cellReadingFromImage(image, visible)).toBeNull();
  expect(cellReadingFromImage(image, GERMINATED)).toEqual(unreviewed(8));
  const manual = counted("dish", "day-1", { germinated: 8 });
  expect(unansweredClasses(manual.tally, visible.answers)).toEqual([
    "ungerminated",
  ]);
  expect(cellReading({ image: null, manual }, visible)).toBeNull();
});
