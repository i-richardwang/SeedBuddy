import { z } from "zod";

import { resourceIdSchema } from "../identifiers/schema";
import { imageDigestSchema, imageFilenameSchema } from "../images/schema";
import { tallySchema } from "../models/classes";
import { timestampSchema } from "../time";
import { initialCountSchema, measurementSchema } from "./measurement";

export const experimentIdSchema = z.uuid();
export const observationIdSchema = z.uuid();
export const treatmentIdSchema = z.uuid();
export const unitIdSchema = z.uuid();
export const observationImageIdSchema = z.uuid();

function calendarParts(day: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === date
    ? [year, month, date]
    : null;
}

export const calendarDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date")
  .refine((day) => calendarParts(day) !== null, "Invalid date");

export type CalendarDay = z.infer<typeof calendarDaySchema>;

/** How many days `later` comes after `day`. Dates without a time are read as UTC, so none is short. */
export function daysAfter(day: CalendarDay, later: CalendarDay): number {
  return (Date.parse(later) - Date.parse(day)) / 86_400_000;
}

export function today(): CalendarDay {
  const now = new Date();
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export const experimentNameSchema = z
  .string()
  .trim()
  .min(1, "Experiment name is required")
  .max(120, "Experiment name must be at most 120 characters");

const plantMaterialSchema = z
  .string()
  .trim()
  .max(120, "Plant material must be at most 120 characters");

const explantTypeSchema = z
  .string()
  .trim()
  .max(120, "Explant type must be at most 120 characters");

const baseMediumSchema = z
  .string()
  .trim()
  .max(200, "Base medium must be at most 200 characters");

const experimentNotesSchema = z
  .string()
  .trim()
  .max(2000, "Notes must be at most 2000 characters");

export const treatmentNameSchema = z
  .string()
  .trim()
  .min(1, "Treatment name is required")
  .max(120, "Treatment name must be at most 120 characters");

const treatmentNoteSchema = z
  .string()
  .trim()
  .max(1000, "Treatment note must be at most 1000 characters");

const treatmentFactorSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, "Factor name is required")
    .max(60, "Factor name must be at most 60 characters"),
  level: z
    .string()
    .trim()
    .min(1, "Factor level is required")
    .max(60, "Factor level must be at most 60 characters"),
  unit: z.string().trim().max(20, "Unit must be at most 20 characters"),
});

export type TreatmentFactor = z.infer<typeof treatmentFactorSchema>;

export function formatFactor(factor: TreatmentFactor | null): string {
  if (!factor) return "";
  return `${factor.name} ${factor.level}${factor.unit ? ` ${factor.unit}` : ""}`.trim();
}

export const unitCodeSchema = z
  .string()
  .trim()
  .min(1, "Unit code is required")
  .max(60, "Unit code must be at most 60 characters");

const observationNoteSchema = z
  .string()
  .trim()
  .max(500, "Observation note must be at most 500 characters");

export const experimentSchema = z.strictObject({
  modelId: resourceIdSchema,
  pinnedVersionId: resourceIdSchema.nullable(),
  archivedAt: timestampSchema.nullable(),
  id: experimentIdSchema,
  name: experimentNameSchema,
  plantMaterial: plantMaterialSchema,
  explantType: explantTypeSchema,
  baseMedium: baseMediumSchema,
  notes: experimentNotesSchema,
  inoculatedOn: calendarDaySchema,
  countsUnclear: z.boolean(),
  measurement: measurementSchema,
  createdAt: timestampSchema,
});

export type Experiment = z.infer<typeof experimentSchema>;

/** An experiment with the settings its results do not rest on, which no release freezes. */
export const experimentSetupSchema = experimentSchema.extend({
  // Confirmed photographs the experiment counts join its model's samples by themselves.
  syncSamples: z.boolean(),
});

export type ExperimentSetup = z.infer<typeof experimentSetupSchema>;

const replicateCountSchema = z
  .int()
  .min(1, "A treatment needs at least one replicate")
  .max(200, "A treatment can have at most 200 replicates");

const treatmentDesignSchema = z.strictObject({
  name: treatmentNameSchema,
  factor: treatmentFactorSchema.nullable().default(null),
  note: treatmentNoteSchema.default(""),
  replicates: replicateCountSchema,
});

export type TreatmentDesign = z.infer<typeof treatmentDesignSchema>;
export type TreatmentDesignInput = z.input<typeof treatmentDesignSchema>;

function distinctNames(items: readonly { name: string }[]): boolean {
  const names = items.map((item) => item.name.toLowerCase());
  return new Set(names).size === names.length;
}

function distinctIds(ids: readonly string[]): boolean {
  return new Set(ids).size === ids.length;
}

export const experimentRequestSchema = z.strictObject({
  name: experimentNameSchema,
  plantMaterial: plantMaterialSchema.default(""),
  explantType: explantTypeSchema.default(""),
  baseMedium: baseMediumSchema.default(""),
  notes: experimentNotesSchema.default(""),
  inoculatedOn: calendarDaySchema,
  countsUnclear: z.boolean().default(false),
  syncSamples: z.boolean().default(false),
  // Omitted, the model's default classes over each unit's first observation.
  measurement: measurementSchema.optional(),
  treatments: z
    .array(treatmentDesignSchema)
    .min(1, "An experiment needs at least one treatment")
    .max(50, "An experiment can have at most 50 treatments")
    .refine(distinctNames, "Two treatments cannot share a name"),
  model: resourceIdSchema,
});

export type ExperimentRequest = z.infer<typeof experimentRequestSchema>;
export type ExperimentRequestInput = z.input<typeof experimentRequestSchema>;

export const experimentUpdateSchema = z.strictObject({
  experiment: experimentIdSchema,
  name: experimentNameSchema,
  plantMaterial: plantMaterialSchema,
  explantType: explantTypeSchema,
  baseMedium: baseMediumSchema,
  notes: experimentNotesSchema,
  inoculatedOn: calendarDaySchema,
  countsUnclear: z.boolean(),
  // Omitted, the setting stays as it is.
  syncSamples: z.boolean().optional(),
  measurement: measurementSchema,
  model: resourceIdSchema.optional(),
});

export type ExperimentUpdate = z.infer<typeof experimentUpdateSchema>;

export const experimentRefSchema = z.strictObject({
  experiment: experimentIdSchema,
});

export const reopenExperimentSchema = experimentRefSchema.extend({
  followDefault: z.boolean().optional(),
});
export type ReopenExperiment = z.infer<typeof reopenExperimentSchema>;

export const experimentVersionPinSchema = experimentRefSchema.extend({
  versionId: resourceIdSchema.nullable(),
});
export type ExperimentVersionPin = z.infer<typeof experimentVersionPinSchema>;

export type ExperimentRef = z.infer<typeof experimentRefSchema>;

export const treatmentSchema = z.strictObject({
  id: treatmentIdSchema,
  name: treatmentNameSchema,
  factor: treatmentFactorSchema.nullable(),
  note: treatmentNoteSchema,
  position: z.int().min(1),
});

export type Treatment = z.infer<typeof treatmentSchema>;

export const treatmentRefSchema = z.strictObject({
  experiment: experimentIdSchema,
  treatment: treatmentIdSchema,
});

export type TreatmentRef = z.infer<typeof treatmentRefSchema>;

export const treatmentRequestSchema = treatmentDesignSchema.extend({
  experiment: experimentIdSchema,
});

export type TreatmentRequest = z.infer<typeof treatmentRequestSchema>;

export const replicateRequestSchema = treatmentRefSchema.extend({
  replicates: replicateCountSchema,
});

export type ReplicateRequest = z.infer<typeof replicateRequestSchema>;

export const treatmentUpdateSchema = treatmentRefSchema.extend({
  name: treatmentNameSchema,
  factor: treatmentFactorSchema.nullable(),
  note: treatmentNoteSchema,
});

export type TreatmentUpdate = z.infer<typeof treatmentUpdateSchema>;

export const unitRefSchema = z.strictObject({
  experiment: experimentIdSchema,
  unit: unitIdSchema,
});

export type UnitRef = z.infer<typeof unitRefSchema>;

export const unitRequestSchema = unitRefSchema.extend({
  observation: observationIdSchema.optional(),
  treatment: treatmentIdSchema.optional(),
});

export const unitUpdateSchema = unitRefSchema.extend({
  code: unitCodeSchema,
  treatment: treatmentIdSchema,
});

export type UnitUpdate = z.infer<typeof unitUpdateSchema>;

export const UNIT_PAGE_SIZES = [20, 50, 100, 200] as const;

export const DEFAULT_UNIT_PAGE_SIZE =
  50 satisfies (typeof UNIT_PAGE_SIZES)[number];

export const MAX_UNIT_PAGE_SIZE = UNIT_PAGE_SIZES[UNIT_PAGE_SIZES.length - 1];

export const MAX_UNIT_QUERY_LENGTH = 200;

const namedUnitsSchema = z
  .array(unitIdSchema)
  .min(1)
  .max(MAX_UNIT_PAGE_SIZE)
  .refine(distinctIds, "Units must be distinct");

// Explicit unit IDs, or a treatment filter (null = all) guarded by an expected unit count.
export const unitSelectionSchema = z.union([
  namedUnitsSchema,
  z.strictObject({
    treatment: treatmentIdSchema.nullable(),
    expected: z.int().min(1),
  }),
]);

export type UnitSelection = z.infer<typeof unitSelectionSchema>;

export const unitBaselinesUpdateSchema = z.strictObject({
  experiment: experimentIdSchema,
  units: unitSelectionSchema,
  observation: observationIdSchema.nullable(),
});

export type UnitBaselinesUpdate = z.infer<typeof unitBaselinesUpdateSchema>;

/** Null returns the units to the experiment's default initial count. */
export const unitInitialCountsUpdateSchema = z.strictObject({
  experiment: experimentIdSchema,
  units: unitSelectionSchema,
  initialCount: initialCountSchema.nullable(),
});

export type UnitInitialCountsUpdate = z.infer<
  typeof unitInitialCountsUpdateSchema
>;

export const unitsReachedSchema = z.strictObject({
  units: z.int().min(0),
});

export type UnitsReached = z.infer<typeof unitsReachedSchema>;

export const unitsTreatmentUpdateSchema = z.strictObject({
  experiment: experimentIdSchema,
  units: namedUnitsSchema,
  treatment: treatmentIdSchema,
});

export type UnitsTreatmentUpdate = z.infer<typeof unitsTreatmentUpdateSchema>;

const manualRevisionIdSchema = z.uuid();

const manualRecordFields = {
  // Counts up from 1 within the unit and the day.
  number: z.int().min(1),
  recordedAt: timestampSchema,
  // The author's name at the time. Null for a count from before counts named their author.
  recordedBy: z.string().nullable(),
};

export const manualReadingSchema = z.strictObject({
  unit: unitIdSchema,
  observation: observationIdSchema,
  tally: tallySchema,
  revisionId: manualRevisionIdSchema,
  ...manualRecordFields,
});

export type ManualReading = z.infer<typeof manualReadingSchema>;

/** One entry in the history of a unit's manual count on a day. Entries are never edited or removed. */
export const manualRevisionSchema = z.strictObject({
  id: manualRevisionIdSchema,
  // Null when the count was withdrawn.
  tally: tallySchema.nullable(),
  ...manualRecordFields,
});

export type ManualRevision = z.infer<typeof manualRevisionSchema>;

const manualReadingEntrySchema = z.strictObject({
  unit: unitIdSchema,
  tally: tallySchema.nullable(),
  // The `revisionId` this entry replaces, or null when no count stood. The entry is refused once
  // anything else stands, so nobody's count is replaced unseen.
  expectedRevisionId: manualRevisionIdSchema.nullable(),
});

export type ManualReadingEntry = z.infer<typeof manualReadingEntrySchema>;

export const manualReadingsRequestSchema = z.strictObject({
  experiment: experimentIdSchema,
  observation: observationIdSchema,
  readings: z
    .array(manualReadingEntrySchema)
    .min(1, "No counts to record")
    .refine(
      (entries) => distinctIds(entries.map((entry) => entry.unit)),
      "Units must be distinct",
    ),
});

export type ManualReadingsRequest = z.infer<typeof manualReadingsRequestSchema>;

export const experimentObservationSchema = z.strictObject({
  id: observationIdSchema,
  ordinal: z.int().min(1),
  observedOn: calendarDaySchema,
  note: observationNoteSchema,
  hasRecords: z.boolean(),
  // Whether a unit takes its baseline on this day, which matters only under `measured_day`.
  baselineDay: z.boolean(),
});

export type ExperimentObservation = z.infer<typeof experimentObservationSchema>;

export const observationRefSchema = z.strictObject({
  experiment: experimentIdSchema,
  observation: observationIdSchema,
});

export type ObservationRef = z.infer<typeof observationRefSchema>;

export const manualEntryRequestSchema = observationRefSchema.extend({
  treatment: treatmentIdSchema,
});

export const photoSlotsRequestSchema = experimentRefSchema.extend({
  observation: observationIdSchema.optional(),
});

export type PhotoSlotsRequest = z.infer<typeof photoSlotsRequestSchema>;

const observationRequestSchema = z.strictObject({
  experiment: experimentIdSchema,
  observedOn: calendarDaySchema,
  note: observationNoteSchema.default(""),
});

export type ObservationRequest = z.infer<typeof observationRequestSchema>;

export const observationUpdateSchema = observationRefSchema.extend({
  observedOn: calendarDaySchema,
  note: observationNoteSchema,
});

export type ObservationUpdate = z.infer<typeof observationUpdateSchema>;

export const observationImageRefSchema = z.strictObject({
  experiment: experimentIdSchema,
  observationImage: observationImageIdSchema,
});

export type ObservationImageRef = z.infer<typeof observationImageRefSchema>;

/** Workbench only: what a person takes off a unit goes back to their photo inbox unless they decline. */
export const observationImageRemovalSchema = observationImageRefSchema.extend({
  returnToInbox: z.boolean().default(true),
});

const unitPhotoSchema = z.strictObject({
  unit: unitIdSchema,
  digest: imageDigestSchema,
  filename: imageFilenameSchema,
  // The photograph the unit holds that day and this one replaces, or null when it holds none. The
  // photo is refused once the unit holds anything else, so nobody's photo is replaced unseen.
  replaces: imageDigestSchema.nullable(),
  // Sets unclear on upload; never clears an existing unclear flag.
  unclear: z.boolean().optional(),
});

export type UnitPhoto = z.infer<typeof unitPhotoSchema>;

export const observationImageAssignmentSchema = z.strictObject({
  experiment: experimentIdSchema,
  observation: observationIdSchema,
  images: z.array(unitPhotoSchema).min(1, "No images to assign"),
});

export const observationRecordSchema = observationRequestSchema.extend({
  images: z.array(unitPhotoSchema).default([]),
});

export type ObservationRecord = z.infer<typeof observationRecordSchema>;

export type ObservationImageAssignment = z.infer<
  typeof observationImageAssignmentSchema
>;

export const observationImageAssignmentResultSchema = z.strictObject({
  observation: experimentObservationSchema,
  assigned: z.int().min(0),
});

export type ObservationImageAssignmentResult = z.infer<
  typeof observationImageAssignmentResultSchema
>;

// "unread" means the model has no trained version yet (nothing queued or failed).
const IMAGE_ANALYSIS_STATES = [
  "unread",
  "pending",
  "failed",
  "analyzed",
  "reviewed",
] as const;

export const imageAnalysisStateSchema = z.enum(IMAGE_ANALYSIS_STATES);

export type ImageAnalysisState = z.infer<typeof imageAnalysisStateSchema>;
