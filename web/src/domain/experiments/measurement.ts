import { z } from "zod";

import { chosenClasses, classListSchema } from "../models/classes";
import type { Model } from "../models/schema";

export const MAX_INITIAL_COUNT = 100_000;

/** How many seeds or explants a unit started with, as set up rather than counted. */
export const initialCountSchema = z
  .int()
  .min(1, "An initial count is at least 1")
  .max(MAX_INITIAL_COUNT, `An initial count is at most ${MAX_INITIAL_COUNT}`);

/**
 * What an experiment measures, the same on every observation: how many instances fall in
 * `numeratorClasses`, and what that count divides by.
 */
export const measurementSchema = z.discriminatedUnion("baselineMode", [
  // One observation of each unit supplies the denominator of every later one.
  z.strictObject({
    baselineMode: z.literal("measured_day"),
    numeratorClasses: classListSchema,
    denominatorClasses: classListSchema,
  }),
  // The denominator is known from setup, so every observation has a rate.
  z.strictObject({
    baselineMode: z.literal("fixed_count"),
    numeratorClasses: classListSchema,
    defaultInitialCount: initialCountSchema,
  }),
  // Each observation divides by what is visible on that same day.
  z
    .strictObject({
      baselineMode: z.literal("same_day"),
      numeratorClasses: classListSchema,
      denominatorClasses: classListSchema,
    })
    .refine(
      ({ numeratorClasses, denominatorClasses }) =>
        numeratorClasses.every((name) => denominatorClasses.includes(name)),
      {
        path: ["denominatorClasses"],
        message: "A visible proportion counts its numerator classes in both",
      },
    ),
]);

export type Measurement = z.infer<typeof measurementSchema>;
export type BaselineMode = Measurement["baselineMode"];

export const BASELINE_MODES = [
  "measured_day",
  "fixed_count",
  "same_day",
] as const satisfies readonly BaselineMode[];

/**
 * What the ratio means. A visible proportion is not a germination rate: grown seedlings can hide
 * the seeds that never germinated, so its denominator is not what the unit started with.
 */
export const rateKindSchema = z.enum(["rate", "visible_proportion"]);
export type RateKind = z.infer<typeof rateKindSchema>;

export function rateKind({
  baselineMode,
}: Pick<Measurement, "baselineMode">): RateKind {
  return baselineMode === "same_day" ? "visible_proportion" : "rate";
}

export function modelMeasurement(
  model: Pick<Model, "numeratorClasses" | "denominatorClasses">,
): Measurement {
  return {
    baselineMode: "measured_day",
    numeratorClasses: [...model.numeratorClasses],
    denominatorClasses: [...model.denominatorClasses],
  };
}

/** The measurement in the model's class order; refuses classes the model does not have. */
export function measurementOver(
  { classes }: Pick<Model, "classes">,
  measurement: Measurement,
): Measurement {
  const numeratorClasses = chosenClasses(classes, measurement.numeratorClasses);
  return measurement.baselineMode === "fixed_count"
    ? { ...measurement, numeratorClasses }
    : {
        ...measurement,
        numeratorClasses,
        denominatorClasses: chosenClasses(
          classes,
          measurement.denominatorClasses,
        ),
      };
}

/** The measurement as one day applied it. Days differ only in results kept from before they shared one. */
export function measurementOn(
  measurement: Measurement,
  { numeratorClasses }: Pick<Measurement, "numeratorClasses">,
): Measurement {
  return { ...measurement, numeratorClasses };
}

/** A sum over `classes` that a source can give only when it answers for all of `answers`. */
export interface Counting {
  classes: readonly string[];
  answers: readonly string[];
}

/** A visible proportion takes both of its counts from one source, so either asks for both. */
export function numeratorCounting(measurement: Measurement): Counting {
  const classes = measurement.numeratorClasses;
  return measurement.baselineMode === "same_day"
    ? { classes, answers: measurement.denominatorClasses }
    : { classes, answers: classes };
}

/** Null when the denominator is set up rather than counted. */
export function denominatorCounting(
  measurement: Exclude<Measurement, { baselineMode: "fixed_count" }>,
): Counting;
export function denominatorCounting(measurement: Measurement): Counting | null;
export function denominatorCounting(measurement: Measurement): Counting | null {
  if (measurement.baselineMode === "fixed_count") return null;
  const classes = measurement.denominatorClasses;
  return { classes, answers: classes };
}

/** The counts the measurement reads off one day. */
export function dayCountings(
  measurement: Measurement,
  { baselineDay }: { baselineDay: boolean },
): Counting[] {
  const denominator = denominatorCounting(measurement);
  const counted = measurement.baselineMode === "same_day" || baselineDay;
  return [
    numeratorCounting(measurement),
    ...(denominator && counted ? [denominator] : []),
  ];
}

/** The classes a manual count has to answer to be complete on a day. */
export function requiredManualClasses(
  measurement: Measurement,
  day: { baselineDay: boolean },
): string[] {
  return [
    ...new Set(
      dayCountings(measurement, day).flatMap(({ answers }) => answers),
    ),
  ];
}
