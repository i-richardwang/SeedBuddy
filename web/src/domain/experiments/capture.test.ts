import { describe, expect, test } from "bun:test";

import { captureRound, nextToCapture } from "./capture";
import type { PhotoSlot } from "./read-model";

const DAY = "2026-08-08";

function slot(id: string, over: Partial<PhotoSlot> = {}): PhotoSlot {
  return {
    id,
    code: id,
    treatment: id.slice(0, 1),
    leftOn: null,
    photo: null,
    previous: null,
    ...over,
  };
}

const slots = [
  slot("A1", { photo: "a".repeat(64) }),
  slot("A2"),
  slot("A3", { leftOn: "2026-08-01" }),
  slot("A4", { leftOn: DAY }),
  slot("B1"),
  slot("B2"),
];
const ids = (list: readonly PhotoSlot[]) => list.map((item) => item.id);

describe("photographing units one after another", () => {
  test("waits for units on the bench without a photograph", () => {
    const round = captureRound(slots, DAY);
    expect(ids(round.units)).toEqual(["A1", "A2", "A4", "B1", "B2"]);
    expect(round.taken).toBe(1);
    expect(ids(round.waiting)).toEqual(["A2", "B1", "B2"]);
  });

  test("keeps to one treatment", () => {
    const round = captureRound(slots, DAY, "B");
    expect(ids(round.units)).toEqual(["B1", "B2"]);
    expect(round.taken).toBe(0);
  });

  test("goes on from the current unit and returns to those skipped", () => {
    const round = captureRound(slots, DAY);
    const after = (id: string) => nextToCapture(round, id)?.id;
    expect(after("A1")).toBe("A2");
    expect(after("A2")).toBe("B1");
    expect(after("B2")).toBe("A2");
    expect(nextToCapture(captureRound([slot("A1")], DAY), "A1")).toBeNull();
  });
});
