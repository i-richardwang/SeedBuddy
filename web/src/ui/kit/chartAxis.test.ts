import { describe, expect, test } from "bun:test";

import { axisFloor, axisLabelValues, errorWhisker } from "./chartAxis";

describe("chart axis contract", () => {
  test("a spread larger than its mean stops its lower whisker at a zero floor", () => {
    expect(errorWhisker(2, 5, 0)).toEqual([2, 5]);
    expect(errorWhisker(8, 5, 0)).toEqual([5, 5]);
    expect(errorWhisker(0, 3, 0)).toEqual([0, 3]);
  });

  test("an axis without a fixed floor keeps whiskers symmetric", () => {
    expect(errorWhisker(-2, 5, undefined)).toEqual([5, 5]);
  });

  test("nothing is drawn without a value or a positive spread", () => {
    expect(errorWhisker(null, 2, 0)).toBeNull();
    expect(errorWhisker(3, null, 0)).toBeNull();
    expect(errorWhisker(3, 0, 0)).toBeNull();
  });

  test("label values include explicit ticks and fixed domain bounds only", () => {
    expect(axisLabelValues([0, 1], undefined)).toEqual([0, 1]);
    expect(axisLabelValues([0, "auto"], [0, 50, 100])).toEqual([0, 50, 100, 0]);
    expect(axisLabelValues(["auto", "auto"], undefined)).toEqual([]);
    expect(axisFloor([0, "auto"])).toBe(0);
    expect(axisFloor(["dataMin", 10])).toBeUndefined();
  });
});
