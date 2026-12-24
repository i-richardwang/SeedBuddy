import { expect, test } from "bun:test";

import { modelMeasurement } from "../../domain/experiments/measurement";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import {
  draftedMeasurement,
  draftForModel,
  draftOf,
} from "./measurement-draft";

test("an untouched form asks for the measurement the model suggests", () => {
  const draft = draftForModel(SEED_DETECTOR);
  expect(draftedMeasurement(draft, SEED_DETECTOR)).toEqual(
    modelMeasurement(SEED_DETECTOR),
  );
});

test("a fixed count is no measurement until the count is given, and keeps no denominator classes", () => {
  const draft = {
    ...draftForModel(SEED_DETECTOR),
    baselineMode: "fixed_count" as const,
  };
  expect(draftedMeasurement(draft, SEED_DETECTOR)).toBeNull();
  expect(
    draftedMeasurement({ ...draft, defaultInitialCount: 50 }, SEED_DETECTOR),
  ).toEqual({
    baselineMode: "fixed_count",
    numeratorClasses: ["germinated"],
    defaultInitialCount: 50,
  });
});

test("what a visible proportion counts is always part of what it divides by", () => {
  const draft = {
    ...draftForModel(SEED_DETECTOR),
    baselineMode: "same_day" as const,
    numeratorClasses: ["germinated", "empty"],
  };
  expect(draftedMeasurement(draft, SEED_DETECTOR)).toEqual({
    baselineMode: "same_day",
    numeratorClasses: ["germinated", "empty"],
    denominatorClasses: ["ungerminated", "germinated", "empty", "dead"],
  });
  // The class was held there by the mode, so another mode does not inherit it.
  expect(
    draftedMeasurement(
      { ...draft, baselineMode: "measured_day" },
      SEED_DETECTOR,
    ),
  ).toMatchObject({ denominatorClasses: SEED_DETECTOR.denominatorClasses });
});

test("editing starts from the saved measurement, with the model's classes ready for other modes", () => {
  const saved = {
    baselineMode: "fixed_count" as const,
    numeratorClasses: ["dead"],
    defaultInitialCount: 48,
  };
  const draft = draftOf(saved, SEED_DETECTOR);
  expect(draftedMeasurement(draft, SEED_DETECTOR)).toEqual(saved);
  expect(
    draftedMeasurement(
      { ...draft, baselineMode: "measured_day" },
      SEED_DETECTOR,
    ),
  ).toEqual({
    baselineMode: "measured_day",
    numeratorClasses: ["dead"],
    denominatorClasses: SEED_DETECTOR.denominatorClasses,
  });
});
