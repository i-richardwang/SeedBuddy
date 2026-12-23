import { describe, expect, test } from "bun:test";

import { SEED_DETECTOR } from "../models/builtins";
import { ClassInvalidError } from "../models/errors";
import { analysisFrame, unitAnalysis } from "./analysis";
import {
  type Measurement,
  measurementOver,
  measurementSchema,
  modelMeasurement,
  rateKind,
  requiredManualClasses,
} from "./measurement";
import {
  counted,
  fixedCount,
  measuredDay,
  observation,
  sameDay,
} from "./testing";

const VISIBLE = ["ungerminated", "germinated", "dead"];
const baseline = { baselineDay: true };
const later = { baselineDay: false };

const accepts = (value: unknown) => measurementSchema.safeParse(value).success;

describe("what an experiment measures", () => {
  test("each way to divide holds its own answers and no other's", () => {
    expect(accepts(measuredDay())).toBe(true);
    expect(accepts(fixedCount(50))).toBe(true);
    expect(accepts(sameDay())).toBe(true);
    expect(accepts({ ...measuredDay(), defaultInitialCount: 50 })).toBe(false);
    expect(accepts({ ...fixedCount(50), denominatorClasses: VISIBLE })).toBe(
      false,
    );
    expect(accepts({ ...sameDay(), denominatorClasses: undefined })).toBe(
      false,
    );
    expect(accepts(fixedCount(0))).toBe(false);
    expect(accepts(fixedCount(12.5))).toBe(false);
    expect(accepts(measuredDay([]))).toBe(false);
  });

  test("a visible proportion counts within what is visible; a rate need not", () => {
    expect(accepts(sameDay(["germinated"], ["ungerminated"]))).toBe(false);
    expect(accepts(measuredDay(["germinated"], ["ungerminated"]))).toBe(true);
  });

  test("starts from what its model suggests", () => {
    expect(modelMeasurement(SEED_DETECTOR)).toEqual(
      measuredDay(["germinated"], VISIBLE),
    );
  });

  test("keeps the model's class order and refuses a class it does not have", () => {
    expect(
      measurementOver(
        SEED_DETECTOR,
        sameDay(["dead", "germinated"], ["dead", "germinated", "ungerminated"]),
      ),
    ).toEqual(sameDay(["germinated", "dead"], VISIBLE));
    expect(() =>
      measurementOver(SEED_DETECTOR, fixedCount(50, ["shoot"])),
    ).toThrow(ClassInvalidError);
    expect(() =>
      measurementOver(SEED_DETECTOR, measuredDay(["germinated"], ["shoot"])),
    ).toThrow(ClassInvalidError);
  });

  test("only what is visible that day is not a rate", () => {
    expect(
      [measuredDay(), fixedCount(50), sameDay()].map((item) => rateKind(item)),
    ).toEqual(["rate", "rate", "visible_proportion"]);
  });
});

describe("the classes a manual count has to answer", () => {
  const required = (measurement: Measurement) => [
    requiredManualClasses(measurement, baseline),
    requiredManualClasses(measurement, later),
  ];

  test("both counts on a baseline day, the numerator alone on the others", () => {
    expect(required(measuredDay(["germinated"], VISIBLE))).toEqual([
      ["germinated", "ungerminated", "dead"],
      ["germinated"],
    ]);
  });

  test("a single number where the initial count is set up", () => {
    expect(required(fixedCount(50))).toEqual([["germinated"], ["germinated"]]);
  });

  test("everything visible, on every day, for a visible proportion", () => {
    expect(required(sameDay(["germinated"], VISIBLE))).toEqual([
      VISIBLE,
      VISIBLE,
    ]);
  });

  test("are just enough for the analysis to use the count", () => {
    const [first, second] = [observation(1), observation(2)];
    const used = (measurement: Measurement, dropped?: string) => {
      const days = [first, second].map((day) => ({
        observation: day,
        image: null,
        manual: counted(
          "dish",
          day,
          Object.fromEntries(
            requiredManualClasses(measurement, day)
              .filter((name) => name !== dropped)
              .map((name) => [name, 1]),
          ),
        ),
      }));
      return unitAnalysis(
        { events: [], baseline: null, initialCount: null },
        days,
        analysisFrame({ countsUnclear: false, measurement }, [first, second]),
      ).days[1]!.rate;
    };
    for (const measurement of [measuredDay(), fixedCount(2), sameDay()]) {
      expect(used(measurement)).toBe(0.5);
      for (const name of requiredManualClasses(measurement, first))
        expect(used(measurement, name)).toBeNull();
    }
  });
});
