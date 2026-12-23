import { expect, test } from "bun:test";

import { isDoubtful } from "./uncertainty";

test("a few low scores among many boxes are ordinary; a tenth of them is a doubt", () => {
  const scored = (boxes: number, lowConfidenceCount: number) =>
    isDoubtful({ boxes, lowConfidenceCount, minScore: 0.4 });
  expect(scored(30, 0)).toBe(false);
  expect(scored(30, 2)).toBe(false);
  expect(scored(30, 3)).toBe(true);
  expect(scored(4, 1)).toBe(true);
});
