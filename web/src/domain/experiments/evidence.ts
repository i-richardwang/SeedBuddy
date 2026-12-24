import { z } from "zod";

import { type Composition, composition as compositionOf } from "./composition";
import type {
  ResultDesign,
  SheetCell,
  TreatmentDaySummary,
  Unit,
} from "./read-model";
import type { ExperimentResult, ResultContext } from "./result";
import { observationRefSchema, treatmentIdSchema } from "./schema";
import type { SummaryMeasure } from "./statistic";
import { summaryCell } from "./summary";

export const treatmentEvidenceRequestSchema = observationRefSchema.extend({
  treatment: treatmentIdSchema,
  // Null for the experiment as it reads now.
  release: z.uuid().nullable(),
});

export type TreatmentEvidenceRequest = z.infer<
  typeof treatmentEvidenceRequestSchema
>;

/** What one unit gives, or fails to give, its treatment on a day. */
export interface UnitEvidence {
  unit: Pick<Unit, "id" | "code">;
  cell: SheetCell;
}

/**
 * Everything behind one treatment's numbers on one day: every unit, counted or not. It brings its own
 * design, so it reads correctly beside a page that is older than it.
 */
export interface TreatmentEvidence extends ResultContext {
  design: ResultDesign;
  treatment: ResultDesign["treatments"][number];
  observation: ResultDesign["observations"][number];
  summary: TreatmentDaySummary;
  units: UnitEvidence[];
  composition: Record<SummaryMeasure, Composition | null>;
}

/** Null when the result has no such treatment or observation. */
export function treatmentEvidence(
  { design, rows, summary }: ExperimentResult,
  {
    treatment: treatmentId,
    observation: observationId,
  }: Pick<TreatmentEvidenceRequest, "treatment" | "observation">,
  context: ResultContext,
): TreatmentEvidence | null {
  const { treatments, observations } = design;
  const treatment = treatments.find((item) => item.id === treatmentId);
  const at = observations.findIndex((day) => day.id === observationId);
  const observation = observations[at];
  if (!treatment || !observation) return null;
  const own = rows.filter(({ unit }) => unit.treatment === treatment.id);
  return {
    ...context,
    design,
    treatment,
    observation,
    summary: summaryCell(summary, treatment.id, observation.id)!,
    units: own.map(({ unit, cells }) => ({
      unit: { id: unit.id, code: unit.code },
      cell: cells[at]!,
    })),
    composition: {
      count: compositionOf(own, observations, observation, "count"),
      rate: compositionOf(own, observations, observation, "rate"),
    },
  };
}
