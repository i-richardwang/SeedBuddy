import type { Composition } from "./composition";
import type { SheetCell, TreatmentDaySummary, Unit } from "./read-model";
import {
  type ManualRevision,
  observationRefSchema,
  treatmentIdSchema,
} from "./schema";
import type { SummaryMeasure } from "./statistic";

export const treatmentEvidenceRequestSchema = observationRefSchema.extend({
  treatment: treatmentIdSchema,
});

/** What one unit gives, or fails to give, its treatment on a day. */
export interface UnitEvidence {
  unit: Pick<Unit, "id" | "code">;
  cell: SheetCell;
  /** Which entry of the manual count's history stands, and whose it is. Null without a manual count. */
  manual: Pick<ManualRevision, "number" | "recordedBy"> | null;
}

/** Everything behind one treatment's numbers on one day: every unit, counted or not. */
export interface TreatmentEvidence {
  summary: TreatmentDaySummary;
  units: UnitEvidence[];
  composition: Record<SummaryMeasure, Composition | null>;
}
