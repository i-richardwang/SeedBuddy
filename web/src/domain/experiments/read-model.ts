import { z } from "zod";

import { reviewSchema } from "../annotation/readings";
import { REVIEW_SOURCES } from "../annotation/schema";
import { detectionUncertaintySchema } from "../detection/uncertainty";
import { resourceIdSchema } from "../identifiers/schema";
import { dishCircleSchema, dishStateSchema } from "../images/coverage";
import { imageDigestSchema } from "../images/schema";
import { inferenceTaskFailureSchema } from "../inference/tasks";
import { classNameSchema, tallySchema } from "../models/classes";
import { modelSchema } from "../models/schema";
import { cultureEventSchema } from "./culture-events";
import { initialCountSchema, rateKindSchema } from "./measurement";
import {
  calendarDaySchema,
  DEFAULT_UNIT_PAGE_SIZE,
  experimentIdSchema,
  experimentNameSchema,
  experimentObservationSchema,
  experimentSchema,
  imageAnalysisStateSchema,
  MAX_UNIT_PAGE_SIZE,
  MAX_UNIT_QUERY_LENGTH,
  type ManualReading,
  manualReadingSchema,
  manualRevisionSchema,
  observationIdSchema,
  observationImageIdSchema,
  observationImageRefSchema,
  treatmentIdSchema,
  treatmentSchema,
  unitCodeSchema,
  unitIdSchema,
} from "./schema";

export const unitSchema = z.strictObject({
  id: unitIdSchema,
  code: unitCodeSchema,
  treatment: treatmentIdSchema,
  events: z.array(cultureEventSchema),
  // The day that supplies this unit's denominator; null for the first. Used only under "measured_day".
  baseline: observationIdSchema.nullable(),
  // What this unit started with; null for the experiment's default. Used only under "fixed_count".
  initialCount: initialCountSchema.nullable(),
});

export type Unit = z.infer<typeof unitSchema>;

const observationImageCellSchema = z.strictObject({
  id: observationImageIdSchema,
  unit: unitIdSchema,
  observation: observationIdSchema,
  digest: imageDigestSchema,
  filename: z.string(),
  state: imageAnalysisStateSchema,
  detectionTally: tallySchema.nullable(),
  // What the version can find: a class outside it is unread, not zero.
  detectionClasses: z.array(classNameSchema),
  // Which version's detection it is, and the part of the photograph that version read.
  detectionVersionId: z.string().nullable(),
  framingDigest: z.string().nullable(),
  // Null unless an unreviewed detection found boxes. Reads of a whole experiment leave it out.
  uncertainty: detectionUncertaintySchema.nullable(),
  hasPendingAi: z.boolean(),
  annotationTally: tallySchema.nullable(),
  // The confirmed annotation that `annotationTally` counts.
  annotationRevisionId: z.uuid().nullable(),
  error: z.string().nullable(),
  unclear: z.boolean(),
  // Where the dish is, to compare two days by. Null for a model that reads whole photographs.
  dish: dishCircleSchema.nullable(),
});

export type ObservationImageCell = z.infer<typeof observationImageCellSchema>;

const experimentBinding = {
  model: modelSchema,
  effectiveVersionId: z.string().nullable(),
};

/** A model as a result names it. Its settings change no result, and go on changing after one was kept. */
const namedModelSchema = z.strictObject({
  id: resourceIdSchema,
  name: modelSchema.shape.name,
  classes: modelSchema.shape.classes,
});

const designObservationSchema = experimentObservationSchema.extend({
  // What the day counts: the measurement's numerator classes, except in a result kept from before
  // an experiment had one measurement, where days could differ.
  numeratorClasses: z.array(classNameSchema).min(1),
});

export type DesignObservation = z.infer<typeof designObservationSchema>;

const experimentDesignSchema = z.strictObject({
  ...experimentBinding,
  defaultVersionId: z.string().nullable(),
  experiment: experimentSchema,
  treatments: z.array(treatmentSchema),
  observations: z.array(designObservationSchema),
});

export type ExperimentDesign = z.infer<typeof experimentDesignSchema>;

/** What a result was set up as. */
export const resultDesignSchema = experimentDesignSchema
  .omit({ defaultVersionId: true })
  .extend({ model: namedModelSchema });

export type ResultDesign = z.infer<typeof resultDesignSchema>;

/**
 * The model of an experiment as its pages show it: with its settings while the experiment follows them,
 * and as the archived result names it afterwards. Never one's classes with the other's settings.
 */
const shownModelSchema = z.union([modelSchema, namedModelSchema]);

const shownDesignSchema = experimentDesignSchema.extend({
  model: shownModelSchema,
});

export type ShownDesign = z.infer<typeof shownDesignSchema>;

/** Everything an experiment's results are worked out from. */
export interface ExperimentRecords extends ExperimentDesign {
  units: Unit[];
  images: ObservationImageCell[];
  manualReadings: ManualReading[];
}

const unitObservationSchema = z.strictObject({
  observation: designObservationSchema,
  image: observationImageCellSchema
    .extend({
      width: z.int().positive(),
      height: z.int().positive(),
    })
    .nullable(),
  manual: manualReadingSchema.nullable(),
});

const unitNavigationEntrySchema = z.strictObject({
  id: unitIdSchema,
  code: unitCodeSchema,
  treatment: treatmentIdSchema,
});

export type ReviewState = "reviewed" | "unreviewed";

const unitNavigationSchema = z.strictObject({
  treatment: treatmentIdSchema.nullable(),
  position: z.int().min(1),
  total: z.int().min(1),
  previous: unitNavigationEntrySchema.nullable(),
  next: unitNavigationEntrySchema.nullable(),
  // Next unit needing review on the active observation (wraps around); toReview excludes the current unit.
  nextToReview: unitNavigationEntrySchema.nullable(),
  toReview: z.int().min(0),
});

export type UnitNavigation = z.infer<typeof unitNavigationSchema>;

export type UnitNavigationEntry = z.infer<typeof unitNavigationEntrySchema>;

const experimentObservationImageSchema = z.strictObject({
  // Changes when what the page waits for changes. Null once archived, when nothing can.
  stamp: z.string().nullable(),
  ref: observationImageRefSchema,
  experimentName: experimentNameSchema,
  unit: unitNavigationEntrySchema,
  observation: experimentObservationSchema,
  model: shownModelSchema,
  review: reviewSchema,
  // Null once archived, when it can no longer be corrected.
  dish: dishStateSchema.nullable(),
  effectiveVersionId: z.string().nullable(),
  canInfer: z.boolean(),
  failure: inferenceTaskFailureSchema.nullable(),
  unclear: z.boolean(),
});

export type ExperimentObservationImageDetail = z.infer<
  typeof experimentObservationImageSchema
>;

const dayRecordSchema = z.strictObject({
  record: z.union([z.literal("count"), cultureEventSchema.shape.type]),
  recordedBy: z.string(),
});
export type DayRecord = z.infer<typeof dayRecordSchema>;

export const experimentOverviewSchema = z.strictObject({
  ...experimentBinding,
  pendingAiImages: z.int().nonnegative(),
  experiment: experimentSchema,
  treatments: z.int().min(0),
  units: z.int().min(0),
  observations: z.int().min(0),
  lastObservedOn: calendarDaySchema.nullable(),
});

export type ExperimentOverview = z.infer<typeof experimentOverviewSchema>;

export const cellReadingSchema = z.strictObject({
  count: z.int().min(0),
  source: z.enum([...REVIEW_SOURCES, "manual"]),
});
export type CellReading = z.infer<typeof cellReadingSchema>;

export const exclusionSchema = z.discriminatedUnion("reason", [
  z.strictObject({ reason: z.literal("event"), event: cultureEventSchema }),
  z.strictObject({ reason: z.literal("unclear") }),
]);
export type Exclusion = z.infer<typeof exclusionSchema>;

export const statisticSchema = z.strictObject({
  n: z.int().min(1),
  mean: z.number(),
  sd: z.number().nullable(),
  se: z.number().nullable(),
});

export type Statistic = z.infer<typeof statisticSchema>;

/**
 * How many units stopped or started counting since the treatment's last observation with a value.
 * They can move the mean by themselves.
 */
const compositionChangeSchema = z.strictObject({
  previousObservation: observationIdSchema,
  left: z.int().min(0),
  joined: z.int().min(0),
});

export type CompositionChange = z.infer<typeof compositionChangeSchema>;

const treatmentDaySummarySchema = z.strictObject({
  treatment: treatmentIdSchema,
  observation: observationIdSchema,
  count: statisticSchema.nullable(),
  rate: statisticSchema.nullable(),
  // For each measure; null when the same units count as before, or nothing came before.
  compositionChange: z.strictObject({
    count: compositionChangeSchema.nullable(),
    rate: compositionChangeSchema.nullable(),
  }),
});

export type TreatmentDaySummary = z.infer<typeof treatmentDaySummarySchema>;

const baselineGapSchema = z.enum(["unread", "unclear", "event", "zero"]);

export type BaselineGap = z.infer<typeof baselineGapSchema>;

/** What a count divides by, and why it cannot when `gap` is set. */
const denominatorSchema = z.strictObject({
  // The day it was counted on; null for an initial count, which was set up and not observed.
  observation: observationIdSchema.nullable(),
  count: z.int().min(0).nullable(),
  source: z
    .enum([...cellReadingSchema.shape.source.options, "fixed"])
    .nullable(),
  gap: baselineGapSchema.nullable(),
});

export type Denominator = z.infer<typeof denominatorSchema>;

/** The one denominator a unit's days share. A visible proportion has none. */
const unitBaselineSchema = denominatorSchema.extend({
  // True when set for this unit and not taken from the experiment.
  named: z.boolean(),
  // True when a valid count waits for this denominator and cannot use it.
  wanted: z.boolean(),
});

export type UnitBaseline = z.infer<typeof unitBaselineSchema>;

export const experimentSummarySchema = z.strictObject({
  rateKind: rateKindSchema,
  // Units with a valid count that has no usable denominator.
  unrated: z.array(
    z.strictObject({
      id: unitIdSchema,
      code: unitCodeSchema,
      gap: baselineGapSchema,
    }),
  ),
  cells: z.array(treatmentDaySummarySchema),
});

export type ExperimentSummary = z.infer<typeof experimentSummarySchema>;

const cellImageSchema = observationImageCellSchema.omit({
  unit: true,
  observation: true,
});

const cellManualSchema = manualReadingSchema.omit({
  unit: true,
  observation: true,
});

/** The last valid observation before this one, when it counted more. */
const countDropSchema = z.strictObject({
  previousCount: z.int().min(1),
  previousObservation: observationIdSchema,
});

export type CountDrop = z.infer<typeof countDropSchema>;

/** What a unit reads on one day. */
const ratedDaySchema = z.strictObject({
  reading: cellReadingSchema.nullable(),
  unfoundClasses: z.array(classNameSchema),
  exclusion: exclusionSchema.nullable(),
  // Null on a day the measurement gives no rate: the baseline day itself and those before it.
  denominator: denominatorSchema.nullable(),
  rate: z.number().nullable(),
  // A warning only: the day's count and rate stand.
  countDrop: countDropSchema.nullable(),
});

export type RatedDay = z.infer<typeof ratedDaySchema>;

const sheetCellSchema = ratedDaySchema.extend({
  observation: observationIdSchema,
  image: cellImageSchema.nullable(),
  manual: cellManualSchema.nullable(),
});

export type SheetCell = z.infer<typeof sheetCellSchema>;

const sheetRowSchema = z.strictObject({
  unit: unitSchema,
  cells: z.array(sheetCellSchema),
  baseline: unitBaselineSchema.nullable(),
});

export type SheetRow = z.infer<typeof sheetRowSchema>;

const unitDetailSchema = z.strictObject({
  experiment: experimentSchema,
  unit: unitSchema,
  treatments: z.array(treatmentSchema),
  navigation: unitNavigationSchema,
  removable: z.boolean(),
  observations: z.array(unitObservationSchema),
  // What the unit reads on each of those days, in the same order.
  analysis: z.strictObject({
    days: z.array(ratedDaySchema),
    baseline: unitBaselineSchema.nullable(),
  }),
  observation: observationIdSchema.nullable(),
  // Who made the manual count and culture events of that day, where that is known.
  records: z.array(dayRecordSchema),
  // Every manual count of that day, newest first, including those withdrawn.
  manualHistory: z.array(manualRevisionSchema),
  shown: experimentObservationImageSchema.nullable(),
});

export type UnitDetail = z.infer<typeof unitDetailSchema>;

// Returns `instead` with a fallback treatment filter (or null for all) when the requested filter excludes this unit.
export type UnitDetailRead =
  UnitDetail | { instead: Pick<UnitNavigation, "treatment"> };

export const unitPageRequestSchema = z.strictObject({
  treatment: treatmentIdSchema.nullable().default(null),
  query: z.string().trim().max(MAX_UNIT_QUERY_LENGTH).optional(),
  page: z.int().min(1).default(1),
  pageSize: z
    .number()
    .int()
    .min(1)
    .max(MAX_UNIT_PAGE_SIZE)
    .default(DEFAULT_UNIT_PAGE_SIZE),
});

export type UnitPageRequest = z.infer<typeof unitPageRequestSchema>;

const unitPageSchema = z.strictObject({
  rows: z.array(sheetRowSchema),
  treatment: treatmentIdSchema.nullable(),
  query: z.string().optional(),
  total: z.int().min(0),
  page: z.int().min(1),
  pageSize: z.int().min(1).max(MAX_UNIT_PAGE_SIZE),
  pages: z.int().min(1),
});

export type UnitPage = z.infer<typeof unitPageSchema>;

export const EXPERIMENT_TABS = [
  "units",
  "summary",
  "treatments",
] as const satisfies readonly ExperimentView["tab"][];

const experimentViewSchema = z.discriminatedUnion("tab", [
  z.strictObject({ tab: z.literal("units"), units: unitPageRequestSchema }),
  z.strictObject({ tab: z.literal("summary") }),
  z.strictObject({ tab: z.literal("treatments") }),
]);

export type ExperimentView = z.infer<typeof experimentViewSchema>;

export type ExperimentViewRead =
  | { tab: "units"; units: UnitPage }
  // The fingerprint tells a later reading of the evidence whether it still shows this summary.
  | { tab: "summary"; summary: ExperimentSummary; fingerprint: string }
  | { tab: "treatments" };

export const experimentPageRequestSchema = z.strictObject({
  experiment: experimentIdSchema,
  view: experimentViewSchema,
});

const sheetFields = { rateKind: rateKindSchema, units: unitPageSchema };

export const experimentSheetSchema = shownDesignSchema.extend(sheetFields);

/** A sheet of a kept result: all of it was kept, and nothing is read off the experiment today. */
export const resultSheetSchema = resultDesignSchema.extend(sheetFields);

export type ExperimentSheetDetail = z.infer<typeof experimentSheetSchema>;

const treatmentFrameSchema = treatmentSchema.extend({
  hasRecords: z.boolean(),
  units: z.int().min(0),
});

export type TreatmentFrame = z.infer<typeof treatmentFrameSchema>;

// available: units on bench this day; vacant: available units without a photo.
const observationFrameSchema = designObservationSchema.extend({
  // Classes answered by every manual reading, or null when no manual counts exist.
  manualCoverage: z.array(classNameSchema).nullable(),
  photographed: z.int().min(0),
  available: z.int().min(0),
  vacant: z.int().min(0),
});

export type ObservationFrame = z.infer<typeof observationFrameSchema>;

const experimentProgressSchema = z.strictObject({
  photographs: z.int().min(0),
  waiting: z.int().min(0),
  // Digests which photographs wait, so one arriving as another starts waiting still shows.
  waitingDigest: z.string(),
});

export type ExperimentProgress = z.infer<typeof experimentProgressSchema>;

/** Photographs an archive would freeze without a reading. */
export interface ArchiveGaps {
  waiting: number;
  failed: number;
  /** Neither waiting nor failed, and without a count of any kind. */
  unread: number;
}

const experimentFrameSchema = z.strictObject({
  model: shownModelSchema,
  effectiveVersionId: experimentBinding.effectiveVersionId,
  defaultVersionId: z.string().nullable(),
  pendingAiImages: z.int().nonnegative(),
  firstPendingUnit: unitIdSchema.nullable(),
  firstPendingObservation: observationIdSchema.nullable(),
  experiment: experimentSchema,
  treatments: z.array(treatmentFrameSchema),
  observations: z.array(observationFrameSchema),
  hasRecords: z.boolean(),
  // Published results. An experiment with one can no longer be deleted.
  releases: z.int().min(0),
  progress: experimentProgressSchema,
});

export type ExperimentFrame = z.infer<typeof experimentFrameSchema>;

/** A unit's place for a photograph on one observation, or on one not recorded yet. */
const photoSlotSchema = z.strictObject({
  id: unitIdSchema,
  code: unitCodeSchema,
  treatment: treatmentIdSchema,
  leftOn: calendarDaySchema.nullable(),
  /** The photograph it already holds. */
  photo: imageDigestSchema.nullable(),
  /** The unit's last photograph before the observation, to recognize the dish by. */
  previous: z
    .strictObject({ digest: imageDigestSchema, observedOn: calendarDaySchema })
    .nullable(),
});

export type PhotoSlot = z.infer<typeof photoSlotSchema>;

const manualEntryRowSchema = z.strictObject({
  unit: z.strictObject({ id: unitIdSchema, code: unitCodeSchema }),
  photographed: cellReadingSchema.nullable(),
  manual: manualReadingSchema.nullable(),
});

export type ManualEntryRow = z.infer<typeof manualEntryRowSchema>;

export const unitRowOverviewSchema = z.strictObject({
  experiment: experimentSchema,
  treatment: treatmentSchema,
  unit: unitSchema,
  observations: z.array(designObservationSchema),
  rateKind: rateKindSchema,
  cells: z.array(sheetCellSchema),
  baseline: unitBaselineSchema.nullable(),
});

export type UnitRowOverview = z.infer<typeof unitRowOverviewSchema>;
