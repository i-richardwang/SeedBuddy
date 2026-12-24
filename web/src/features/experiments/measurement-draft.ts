import {
  type BaselineMode,
  type Measurement,
  measurementSchema,
} from "../../domain/experiments/measurement";
import type { Model } from "../../domain/models/schema";

/** What the form holds: the answers for every mode, so trying one does not lose another's. */
export interface MeasurementDraft {
  baselineMode: BaselineMode;
  numeratorClasses: string[];
  denominatorClasses: string[];
  defaultInitialCount: number | null;
}

type ModelDefaults = Pick<Model, "numeratorClasses" | "denominatorClasses">;

/** The model's classes, keeping how the rate takes its denominator when the model changes. */
export function draftForModel(
  { numeratorClasses, denominatorClasses }: ModelDefaults,
  { baselineMode, defaultInitialCount }: Partial<MeasurementDraft> = {},
): MeasurementDraft {
  return {
    baselineMode: baselineMode ?? "measured_day",
    numeratorClasses,
    denominatorClasses,
    defaultInitialCount: defaultInitialCount ?? null,
  };
}

export function draftOf(
  measurement: Measurement,
  { denominatorClasses }: ModelDefaults,
): MeasurementDraft {
  return {
    denominatorClasses,
    defaultInitialCount: null,
    ...measurement,
  };
}

/** The measurement as answered so far. Null while the initial count is missing. */
export function draftedMeasurement(
  draft: MeasurementDraft,
  { classes }: Pick<Model, "classes">,
): Measurement | null {
  const { baselineMode, numeratorClasses, defaultInitialCount } = draft;
  const drafted =
    baselineMode === "fixed_count"
      ? { baselineMode, numeratorClasses, defaultInitialCount }
      : {
          baselineMode,
          numeratorClasses,
          denominatorClasses: classes.filter(
            (name) =>
              draft.denominatorClasses.includes(name) ||
              // What a visible proportion counts is part of what is visible.
              (baselineMode === "same_day" && numeratorClasses.includes(name)),
          ),
        };
  const parsed = measurementSchema.safeParse(drafted);
  return parsed.success ? parsed.data : null;
}
