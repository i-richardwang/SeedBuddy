import { z } from "zod";

import {
  cultureEventRefSchema,
  cultureEventsRequestSchema,
  cultureEventsResultSchema,
} from "../../domain/experiments/culture-events";
import {
  ExperimentNotFoundError,
  UnitNotFoundError,
} from "../../domain/experiments/errors";
import {
  experimentOverviewSchema,
  experimentSheetSchema,
  experimentSummarySchema,
  unitPageRequestSchema,
  unitRowOverviewSchema,
  unitSchema,
} from "../../domain/experiments/read-model";
import {
  experimentObservationSchema,
  experimentRefSchema,
  experimentRequestSchema,
  experimentSchema,
  experimentUpdateSchema,
  experimentVersionPinSchema,
  manualReadingSchema,
  manualReadingsRequestSchema,
  observationImageAssignmentResultSchema,
  observationImageAssignmentSchema,
  observationImageRefSchema,
  observationRecordSchema,
  observationRefSchema,
  observationUpdateSchema,
  reopenExperimentSchema,
  replicateRequestSchema,
  treatmentRefSchema,
  treatmentRequestSchema,
  treatmentSchema,
  treatmentUpdateSchema,
  unitBaselinesUpdateSchema,
  unitRefSchema,
  unitsReachedSchema,
  unitsTreatmentUpdateSchema,
  unitUpdateSchema,
} from "../../domain/experiments/schema";
import { imageRefSchema } from "../../domain/images/schema";
import {
  unclearClearedSchema,
  unclearMarkedSchema,
} from "../../domain/images/unclear";
import {
  addReplicates,
  addTreatment,
  archiveExperiment,
  assignObservationImages,
  createExperiment,
  deleteCultureEvent,
  deleteExperiment,
  deleteObservation,
  deleteTreatment,
  deleteUnit,
  moveUnits,
  recordCultureEvents,
  recordManualReadings,
  recordObservation,
  retryObservationImageAnalysis,
  setExperimentVersionPin,
  setUnitBaselines,
  unarchiveExperiment,
  unassignObservationImage,
  updateExperiment,
  updateObservation,
  updateTreatment,
  updateUnit,
} from "../experiments/public";
import { clearImageUnclear, markImageUnclear } from "../images/public";
import {
  experimentSheetDetail,
  experimentSummaryDetail,
  listExperimentOverviews,
  unitRowOverview,
} from "../queries/public";
import { command, query } from "./definition";

export const experimentOperations = [
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "set-experiment-version-pin",
    description:
      "Pin a version of the experiment model or pass null to follow its default. Reopen archived experiments before changing the binding.",
    destructive: true,
    input: experimentVersionPinSchema,
    output: experimentSchema,
    handler: (input, db) => setExperimentVersionPin(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "unarchive-experiment",
    description:
      "Reopen an experiment, retaining its pin unless followDefault is true.",
    destructive: true,
    input: reopenExperimentSchema,
    output: experimentSchema,
    handler: (input, db) => unarchiveExperiment(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "archive-experiment",
    description:
      "Archive an experiment and pin its effective version when available.",
    destructive: true,
    input: experimentRefSchema,
    output: experimentSchema,
    handler: (input, db) => archiveExperiment(input, db),
  }),
  query({
    scopes: ["experiments"],
    name: "list-experiments",
    description:
      "List all experiments with design counts and observation progress.",
    input: z.strictObject({}),
    output: z.array(experimentOverviewSchema),
    handler: () => listExperimentOverviews(),
  }),
  query({
    scopes: ["experiments"],
    name: "get-experiment",
    description:
      "Read an experiment's design and a paginated sheet of resolved unit rows (counts, rates, exclusions, baselines, and sources). Filter optionally by treatment; unknown treatments return not_found, and pages past the end return empty rows.",
    input: experimentRefSchema.extend(unitPageRequestSchema.shape),
    output: experimentSheetSchema,
    handler: async ({ experiment, ...page }) => {
      const sheet = await experimentSheetDetail(experiment, page);
      if (!sheet) {
        throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
      }
      return sheet;
    },
  }),
  query({
    scopes: ["experiments"],
    name: "get-experiment-summary",
    description:
      "Read full-experiment treatment statistics (n, mean, SD, SE for counts and rates) across all units, plus units missing a usable rate baseline (`unrated`).",
    input: experimentRefSchema,
    output: experimentSummarySchema,
    handler: async ({ experiment }) => {
      const summary = await experimentSummaryDetail(experiment);
      if (!summary) {
        throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
      }
      return summary;
    },
  }),
  query({
    scopes: ["experiments"],
    name: "get-unit",
    description:
      "Read a single unit's resolved row (treatment, culture events, observation cells, and rate baseline).",
    input: unitRefSchema,
    output: unitRowOverviewSchema,
    handler: async (ref) => {
      const row = await unitRowOverview(ref);
      if (!row) {
        throw new UnitNotFoundError(
          `Unknown unit: ${ref.unit} in experiment ${ref.experiment}`,
        );
      }
      return row;
    },
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "create-experiment",
    description:
      "Create an experiment and its initial design. `countsUnclear` controls whether unclear photos stay in statistics (default false).",
    destructive: false,
    input: experimentRequestSchema
      .omit({ modelId: true })
      .extend({ model: experimentRequestSchema.shape.modelId }),
    output: experimentSchema,
    handler: ({ model: modelId, ...input }, db) =>
      createExperiment({ ...input, modelId }, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "update-experiment",
    description:
      "Update experiment metadata, inoculation date and countsUnclear. Set model before the first observation. Changing countsUnclear preserves existing inference results.",
    destructive: true,
    input: experimentUpdateSchema
      .omit({ modelId: true })
      .extend({ model: experimentUpdateSchema.shape.modelId }),
    output: experimentSchema,
    handler: ({ model: modelId, ...input }, db) =>
      updateExperiment({ ...input, modelId }, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "delete-experiment",
    description: "Delete an experiment that has no recorded data.",
    destructive: true,
    input: experimentRefSchema,
    output: z.null(),
    handler: (input, db) => deleteExperiment(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "create-treatment",
    description: "Add a treatment and its initial replicate units.",
    destructive: false,
    input: treatmentRequestSchema,
    output: treatmentSchema,
    handler: (input, db) => addTreatment(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "add-replicates",
    description: "Add replicate units to an existing treatment.",
    destructive: false,
    input: replicateRequestSchema,
    output: z.array(unitSchema),
    handler: (input, db) => addReplicates(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "update-treatment",
    description: "Update a treatment's name, factor, or note.",
    destructive: true,
    input: treatmentUpdateSchema,
    output: treatmentSchema,
    handler: (input, db) => updateTreatment(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "delete-treatment",
    description:
      "Delete a treatment and its units. Rejected if it is the last treatment or any of its units have recorded data.",
    destructive: true,
    input: treatmentRefSchema,
    output: z.null(),
    handler: (input, db) => deleteTreatment(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "update-unit",
    description:
      "Rename a unit or change its treatment while preserving its ID and records.",
    destructive: true,
    input: unitUpdateSchema,
    output: unitSchema,
    handler: (input, db) => updateUnit(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "move-units",
    description:
      "Atomically move up to 200 units to another treatment. Rejected if any source treatment would be left empty.",
    destructive: true,
    input: unitsTreatmentUpdateSchema,
    output: z.array(unitSchema),
    handler: (input, db) => moveUnits(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "set-unit-baselines",
    description:
      "Set a custom baseline observation for units' rate denominator (evaluated over the first observation's counted classes), or null to revert to the first observation. Accepts explicit unit IDs or a `{treatment, expected}` selection; does not re-run inference.",
    destructive: true,
    input: unitBaselinesUpdateSchema,
    output: unitsReachedSchema,
    handler: (input, db) => setUnitBaselines(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "delete-unit",
    description:
      "Delete a unit with no recorded data. Rejected if it is the last unit in its treatment.",
    destructive: true,
    input: unitRefSchema,
    output: z.null(),
    handler: (input, db) => deleteUnit(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "create-observation",
    description:
      "Create an observation for a date, optionally assigning uploaded photos atomically. `countedClasses` defaults to the model's default counted classes.",
    destructive: false,
    input: observationRecordSchema,
    output: experimentObservationSchema,
    handler: (input, db, user) => recordObservation(input, db, user),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "update-observation",
    description:
      "Update an observation's date, note, or `countedClasses`. Changing `countedClasses` recounts existing tallies only.",
    destructive: true,
    input: observationUpdateSchema,
    output: experimentObservationSchema,
    handler: (input, db) => updateObservation(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "delete-observation",
    description: "Delete an observation that has no recorded data.",
    destructive: true,
    input: observationRefSchema,
    output: z.null(),
    handler: (input, db) => deleteObservation(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "assign-images-to-observation",
    description:
      "Assign uploaded image digests to units in an observation (replacing any existing photo for that unit). Upload bytes via `POST /api/images` first. Setting `unclear: true` marks the image unclear without clearing existing flags.",
    destructive: false,
    input: observationImageAssignmentSchema,
    output: observationImageAssignmentResultSchema,
    handler: (input, db, user) => assignObservationImages(input, db, user),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "unassign-observation-image",
    description:
      "Remove a photo assignment from an observation without deleting the stored image.",
    destructive: true,
    input: observationImageRefSchema,
    output: z.null(),
    handler: (input, db) => unassignObservationImage(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "retry-observation-image-analysis",
    description: "Re-queue a failed inference task for an observation photo.",
    destructive: true,
    input: observationImageRefSchema,
    output: z.null(),
    handler: (input, db) => retryObservationImageAnalysis(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "mark-image-unclear",
    description:
      "Mark a stored image unclear by digest (idempotent; `marked: false` if already set). Excludes photo-based counts from experiments with `countsUnclear: false` without affecting manual counts or training.",
    destructive: true,
    input: imageRefSchema,
    output: unclearMarkedSchema,
    handler: (input, db) => markImageUnclear(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "clear-image-unclear",
    description:
      "Clear an image's unclear flag by digest (idempotent; `cleared: false` if unset). Does not re-run inference.",
    destructive: true,
    input: imageRefSchema,
    output: unclearClearedSchema,
    handler: (input, db) => clearImageUnclear(input, db),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "enter-manual-readings",
    description:
      "Submit per-unit manual class tallies for an observation (pass `null` to withdraw). Tallies must cover every counted class and take precedence over photo readings; rejected for units that already exited the bench.",
    destructive: true,
    input: manualReadingsRequestSchema,
    output: z.array(manualReadingSchema),
    handler: (input, db, user) => recordManualReadings(input, db, user),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "record-culture-events",
    description:
      "Record a culture event on units at an observation (`contaminated`, `discarded`, `missing` exclude from this observation onward; `discarded`, `harvested`, `missing` end bench lifetime). Explicit unit IDs are all-or-nothing; `{treatment, expected}` skips ineligible units in `passedOver` and rejects if the selection count drifted.",
    destructive: false,
    input: cultureEventsRequestSchema,
    output: cultureEventsResultSchema,
    handler: (input, db, user) => recordCultureEvents(input, db, user),
  }),
  command({
    scopes: ["experiments"],
    transaction: "operation",
    name: "delete-culture-event",
    description: "Remove a recorded culture event.",
    destructive: true,
    input: cultureEventRefSchema,
    output: z.null(),
    handler: (input, db) => deleteCultureEvent(input, db),
  }),
];
