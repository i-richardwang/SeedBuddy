import { businessFailureSchema } from "../../domain/errors";
import type { Unit } from "../../domain/experiments/read-model";
import type { UnitSelection } from "../../domain/experiments/schema";

export type UnitChoice<Chosen = Unit> =
  { units: Chosen[] } | { treatment: string | null; count: number };

export function choiceSize(choice: UnitChoice<{ id: string }>): number {
  return "units" in choice ? choice.units.length : choice.count;
}

export function choiceSelection(
  choice: UnitChoice<{ id: string }>,
): UnitSelection {
  return "units" in choice
    ? choice.units.map((unit) => unit.id)
    : { treatment: choice.treatment, expected: choice.count };
}

export function unlessChanged<Result>(
  command: Promise<Result>,
): Promise<Result | "changed"> {
  return command.catch((error: unknown) => {
    const failure = businessFailureSchema.safeParse(error);
    if (failure.success && failure.data.code === "unit_selection_conflict") {
      return "changed" as const;
    }
    throw error;
  });
}
