import { z } from "zod";

import { experimentCommands } from "../../domain/experiments/commands";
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
} from "../../domain/experiments/read-model";
import {
  LISTED_CELL_CHANGES,
  releaseComparisonRequestSchema,
  releaseSheetRequestSchema,
  releaseSheetSchema,
  resultReleaseSchema,
} from "../../domain/experiments/releases";
import {
  isSameResult,
  resultDiffSchema,
} from "../../domain/experiments/result";
import {
  experimentRefSchema,
  unitRefSchema,
} from "../../domain/experiments/schema";
import { imageCommands } from "../../domain/images/commands";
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
  publishRelease,
  recordCultureEvents,
  recordManualReadings,
  recordObservation,
  retryObservationImageAnalysis,
  setExperimentVersionPin,
  setUnitBaselines,
  setUnitInitialCounts,
  unarchiveExperiment,
  unassignObservationImage,
  updateExperiment,
  updateObservation,
  updateTreatment,
  updateUnit,
} from "../experiments/public";
import { clearImageUnclear, markImageUnclear } from "../images/public";
import {
  experimentReleases,
  experimentSheetDetail,
  experimentSummaryDetail,
  listExperimentOverviews,
  releaseSheetDetail,
  resultComparison,
  unitRowOverview,
} from "../queries/public";
import { command, query } from "./definition";

export const experimentOperations = [
  command({
    ...experimentCommands.setVersionPin,
    transaction: "operation",
    description:
      "Pin a version of the experiment model or pass null to follow its default. Reopen archived experiments before changing the binding.",
    handler: (input, db) => setExperimentVersionPin(input, db),
  }),
  command({
    ...experimentCommands.unarchive,
    transaction: "operation",
    description:
      "Reopen an experiment, retaining its pin unless followDefault is true. It reads its records again; the release that archiving kept stays.",
    handler: (input, db) => unarchiveExperiment(input, db),
  }),
  command({
    ...experimentCommands.archive,
    transaction: "operation",
    description:
      "Archive an experiment. One with recorded data keeps its result as the next release (`kind` `archived`) and pins its effective version; it reads that release until it is reopened.",
    handler: (input, db, user) => archiveExperiment(input, db, user),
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
      "Read an experiment's design and a paginated sheet of resolved unit rows (counts, rates, what each rate divides by, exclusions and sources). `experiment.measurement` states what is counted. For an archived experiment with a kept result, `model` contains only the model's `id`, `name` and `classes` as archived. For an experiment archived without records, `model` still includes the full settings. `rateKind` says what every `rate` means: `rate` is relative to the unit's baseline or initial count, `visible_proportion` only to what is visible that same day and is not a germination rate. Filter optionally by treatment; unknown treatments return not_found, and pages past the end return empty rows.",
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
      "Read full-experiment treatment statistics (n, mean, SD, SE for counts and rates) across all units, plus units with a valid count but no usable denominator (`unrated`). `rateKind` distinguishes a `rate` from a same-day `visible_proportion`.",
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
      "Read a single unit's resolved row (treatment, culture events, observation cells with their denominators, and the unit's baseline).",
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
  query({
    scopes: ["experiments"],
    name: "list-experiment-releases",
    description:
      "List an experiment's released results, newest first, with version, `kind` (`published` by someone, `archived` with the experiment, `upgraded` from an earlier way of counting), label, note, author and model version.",
    input: experimentRefSchema,
    output: z.array(resultReleaseSchema),
    handler: ({ experiment }) => experimentReleases(experiment),
  }),
  query({
    scopes: ["experiments"],
    name: "get-experiment-release",
    description:
      "Read a released result exactly as it was frozen: `release`, the design and `measurement` of that moment, the whole `summary`, and a paginated sheet of unit rows shaped like `get-experiment`. `model` holds the ID, name and classes kept then. Later edits, reviews, model settings, model versions and photo changes never alter it.",
    input: releaseSheetRequestSchema,
    output: releaseSheetSchema,
    handler: (request) => releaseSheetDetail(request),
  }),
  query({
    scopes: ["experiments"],
    name: "compare-experiment-results",
    description: `Compare a release (\`before\`) with another release or, when \`after\` is null, with what the experiment reads now. \`same\` is true exactly when both export the same table. \`conditions\` are changed settings by exported column, \`subjects\` treatments, units and observations only one side has, \`statistics\` changed treatment means, \`cells\` changed readings or rates, and \`evidence\` cells whose numbers stand but were read again. At most ${LISTED_CELL_CHANGES} cells are listed under each; \`totals\` counts them all.`,
    input: releaseComparisonRequestSchema,
    output: resultDiffSchema.extend({
      same: z.boolean(),
      totals: z.strictObject({
        cells: z.int().min(0),
        evidence: z.int().min(0),
      }),
    }),
    handler: async (request) => {
      const diff = await resultComparison(request);
      const { cells, evidence } = diff;
      return {
        same: isSameResult(diff),
        totals: { cells: cells.length, evidence: evidence.length },
        ...diff,
        cells: cells.slice(0, LISTED_CELL_CHANGES),
        evidence: evidence.slice(0, LISTED_CELL_CHANGES),
      };
    },
  }),
  command({
    ...experimentCommands.createRelease,
    transaction: "operation",
    description:
      "Freeze what an experiment reads now, active or archived, as its next numbered result (`version`). A release is permanent: it cannot be changed or deleted, its photos and annotations are kept, and the experiment can no longer be deleted. Photos without a reading are frozen as they are, so check the sheet first. Rejected when the experiment has no recorded data.",
    handler: (input, db, user) => publishRelease(input, db, user),
  }),
  command({
    ...experimentCommands.create,
    transaction: "operation",
    description:
      "Create an experiment and its initial design. `measurement` states what every observation counts (`numeratorClasses`) and what rates divide by. `baselineMode` `measured_day` divides by `denominatorClasses` counted on the unit's first or chosen observation, so only later days have a rate. `fixed_count` divides by `defaultInitialCount`, such as seeds sown per dish, so every day has a rate. `same_day` divides by `denominatorClasses` counted that same day and gives a visible proportion, not a germination rate. Omit it to use the model's default classes with `measured_day`. `countsUnclear` controls whether unclear photos stay in statistics (default false).",
    handler: (input, db) => createExperiment(input, db),
  }),
  command({
    ...experimentCommands.update,
    transaction: "operation",
    description:
      "Update experiment metadata, start date, `measurement` and `countsUnclear`. Set `model` before the first observation, together with a `measurement` in its classes; an experiment that supplies its model's samples must first be removed from the sources with `set-model-sample-source`. Changing `measurement` or `countsUnclear` recounts existing records without re-running inference.",
    handler: (input, db) => updateExperiment(input, db),
  }),
  command({
    ...experimentCommands.delete,
    transaction: "operation",
    description:
      "Delete an experiment that has no recorded data and no released result. One that supplies its model's samples must first be removed from the sources with `set-model-sample-source`.",
    handler: (input, db) => deleteExperiment(input, db),
  }),
  command({
    ...experimentCommands.createTreatment,
    transaction: "operation",
    description: "Add a treatment and its initial replicate units.",
    handler: (input, db) => addTreatment(input, db),
  }),
  command({
    ...experimentCommands.addReplicates,
    transaction: "operation",
    description: "Add replicate units to an existing treatment.",
    handler: (input, db) => addReplicates(input, db),
  }),
  command({
    ...experimentCommands.updateTreatment,
    transaction: "operation",
    description: "Update a treatment's name, factor, or note.",
    handler: (input, db) => updateTreatment(input, db),
  }),
  command({
    ...experimentCommands.deleteTreatment,
    transaction: "operation",
    description:
      "Delete a treatment and its units. Rejected if it is the last treatment or any of its units have recorded data.",
    handler: (input, db) => deleteTreatment(input, db),
  }),
  command({
    ...experimentCommands.updateUnit,
    transaction: "operation",
    description:
      "Rename a unit or change its treatment while preserving its ID and records.",
    handler: (input, db) => updateUnit(input, db),
  }),
  command({
    ...experimentCommands.moveUnits,
    transaction: "operation",
    description:
      "Atomically move up to 200 units to another treatment. Rejected if any source treatment would be left empty.",
    handler: (input, db) => moveUnits(input, db),
  }),
  command({
    ...experimentCommands.setUnitBaselines,
    transaction: "operation",
    description:
      "Under `baselineMode` `measured_day`, choose the observation that supplies units' rate denominator, or null to revert to the first observation. Rejected under other modes. Accepts explicit unit IDs or a `{treatment, expected}` selection; does not re-run inference.",
    handler: (input, db) => setUnitBaselines(input, db),
  }),
  command({
    ...experimentCommands.setUnitInitialCounts,
    transaction: "operation",
    description:
      "Under `baselineMode` `fixed_count`, set what units started with where it differs from the experiment's `defaultInitialCount`, or null to revert to it. Rejected under other modes. Accepts explicit unit IDs or a `{treatment, expected}` selection.",
    handler: (input, db) => setUnitInitialCounts(input, db),
  }),
  command({
    ...experimentCommands.deleteUnit,
    transaction: "operation",
    description:
      "Delete a unit with no recorded data. Rejected if it is the last unit in its treatment.",
    handler: (input, db) => deleteUnit(input, db),
  }),
  command({
    ...experimentCommands.createObservation,
    transaction: "operation",
    description:
      "Create an observation for a date, optionally assigning uploaded photos atomically. What it counts comes from the experiment's `measurement`.",
    handler: (input, db, user) => recordObservation(input, db, user),
  }),
  command({
    ...experimentCommands.updateObservation,
    transaction: "operation",
    description: "Update an observation's date or note.",
    handler: (input, db) => updateObservation(input, db),
  }),
  command({
    ...experimentCommands.deleteObservation,
    transaction: "operation",
    description: "Delete an observation that has no recorded data.",
    handler: (input, db) => deleteObservation(input, db),
  }),
  command({
    ...experimentCommands.assignImages,
    transaction: "operation",
    description:
      "Assign uploaded image digests to units in an observation. Upload bytes via `POST /api/images` first. `replaces` is required: the digest of the photo you last read on that unit and day, or null when it had none. If any unit holds another photo by now, nothing is assigned and the conflict names those units by code and ID; read them again before replacing anything. A replaced photo returns to your photo inbox. Setting `unclear: true` marks the image unclear without clearing existing flags.",
    handler: (input, db, user) => assignObservationImages(input, db, user),
  }),
  command({
    ...experimentCommands.unassignImage,
    transaction: "operation",
    description:
      "Remove a photo assignment from an observation without deleting the stored image.",
    handler: (input, db) => unassignObservationImage(input, db),
  }),
  command({
    ...experimentCommands.retryImageAnalysis,
    transaction: "operation",
    description: "Re-queue a failed inference task for an observation photo.",
    handler: (input, db) => retryObservationImageAnalysis(input, db),
  }),
  command({
    ...imageCommands.markUnclear,
    transaction: "operation",
    description:
      "Mark a stored image unclear by digest (idempotent; `marked: false` if already set). Excludes photo-based counts from experiments with `countsUnclear: false` without affecting manual counts or training.",
    handler: (input, db) => markImageUnclear(input, db),
  }),
  command({
    ...imageCommands.clearUnclear,
    transaction: "operation",
    description:
      "Clear an image's unclear flag by digest (idempotent; `cleared: false` if unset). Does not re-run inference.",
    handler: (input, db) => clearImageUnclear(input, db),
  }),
  command({
    ...experimentCommands.enterManualReadings,
    transaction: "operation",
    description:
      "Submit per-unit manual class tallies for an observation (pass `null` to withdraw). Tallies must cover the experiment's `numeratorClasses`, and its `denominatorClasses` too under `same_day` or on an observation that serves any unit as its baseline. They take precedence over photo readings; rejected for units that already exited the bench. Every count and withdrawal stays in the unit's history. `expectedRevisionId` is required: the `revisionId` you last read, or null when there was no count. If anyone changed one of those counts since, nothing is entered and the conflict names the units by code and ID; read them again before replacing anything. An unchanged tally adds nothing.",
    handler: (input, db, user) => recordManualReadings(input, db, user),
  }),
  command({
    ...experimentCommands.recordCultureEvents,
    transaction: "operation",
    description:
      "Record a culture event on units at an observation (`contaminated`, `discarded`, `missing` exclude from this observation onward; `discarded`, `harvested`, `missing` end bench lifetime). Explicit unit IDs are all-or-nothing; `{treatment, expected}` skips ineligible units in `passedOver` and rejects if the selection count drifted.",
    handler: (input, db, user) => recordCultureEvents(input, db, user),
  }),
  command({
    ...experimentCommands.deleteCultureEvent,
    transaction: "operation",
    description: "Remove a recorded culture event.",
    handler: (input, db) => deleteCultureEvent(input, db),
  }),
];
