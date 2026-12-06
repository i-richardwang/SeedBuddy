import { z } from "zod";

import { resourceIdSchema } from "../../domain/identifiers/schema";
import { modelRefSchema } from "../../domain/models/schema";
import { TrainingRunNotFoundError } from "../../domain/training/errors";
import {
  observedEpochSchema,
  offlineRunSchema,
  recordImportSchema,
} from "../../domain/training/history";
import {
  trainingControlSchema,
  trainingRecipeSchema,
  trainingRunSchema,
} from "../../domain/training/schema";
import {
  listModelTrainingRuns,
  listTrainingWorkerOverviews,
  readTrainingHistory,
} from "../queries/public";
import {
  controlTrainingRun,
  createTrainingRun,
  importTrainingRecord,
} from "../training/public";
import { command, query } from "./definition";

const historyFields = {
  epochs: z.array(observedEpochSchema),
  outputs: z.array(
    z.strictObject({
      id: resourceIdSchema,
      selectedEpoch: z.int().positive().nullable(),
    }),
  ),
};
export const trainingOperations = [
  query({
    scopes: ["models"],
    name: "list-training-workers",
    description:
      "List shared Workers and the caller's personal Workers with online status.",
    input: z.strictObject({}),
    output: z.array(
      z.strictObject({
        workerId: resourceIdSchema,
        online: z.boolean(),
        personal: z.boolean(),
      }),
    ),
    handler: (_input, user) => listTrainingWorkerOverviews(user),
  }),
  command({
    scopes: ["models"],
    transaction: "service",
    name: "start-training-run",
    description:
      "Freeze confirmed corpus samples in the optional tag scope and queue a training run on any shared Worker or an eligible `targetWorkerId` from `list-training-workers`. Returns immediately with the run ID.",
    destructive: false,
    input: modelRefSchema.extend({
      tagIds: z.array(z.uuid()).optional(),
      recipe: trainingRecipeSchema,
      targetWorkerId: resourceIdSchema.nullable(),
    }),
    output: trainingRunSchema,
    handler: ({ model, tagIds, recipe, targetWorkerId }, user) =>
      createTrainingRun(model, { tagIds, recipe, targetWorkerId }, user),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "import-training-record",
    description:
      "Import measured epochs for an existing imported model version, or record an independent run using its ID, recipe and external corpus. Repeated metrics must agree.",
    destructive: false,
    input: recordImportSchema,
    output: z.strictObject({ runId: resourceIdSchema }),
    handler: (input, db) => importTrainingRecord(input, db),
  }),
  query({
    scopes: ["models"],
    name: "get-training-run",
    description:
      "Read training state, current execution identity and epoch metrics",
    input: z.strictObject({ runId: resourceIdSchema }),
    output: z.discriminatedUnion("kind", [
      trainingRunSchema.extend({ ...historyFields, scopeLabel: z.string() }),
      offlineRunSchema.extend(historyFields),
    ]),
    handler: async ({ runId }) => {
      const history = await readTrainingHistory({ runId });
      if (!history)
        throw new TrainingRunNotFoundError(`Unknown training run: ${runId}`);
      const { epochs } = history;
      const outputs = history.outputs.map(({ id, selectedEpoch }) => ({
        id,
        selectedEpoch,
      }));
      return history.kind === "managed"
        ? { ...history.run, epochs, outputs, scopeLabel: history.scopeLabel }
        : { ...history.run, epochs, outputs };
    },
  }),
  query({
    scopes: ["models"],
    name: "list-training-runs",
    description: "List up to 100 recent training runs for a model",
    input: modelRefSchema,
    output: z.array(
      z.discriminatedUnion("kind", [trainingRunSchema, offlineRunSchema]),
    ),
    handler: ({ model }) => listModelTrainingRuns(model),
  }),
  command({
    scopes: ["models"],
    transaction: "service",
    name: "control-training-run",
    description:
      "Pause, cancel, or resume a training run against its current attempt number. Resume can target another eligible Worker or pass restart to discard local checkpoints.",
    destructive: true,
    input: modelRefSchema.extend({
      runId: resourceIdSchema,
      attempt: z.int().nonnegative(),
      control: trainingControlSchema,
    }),
    output: trainingRunSchema,
    handler: ({ model, runId, attempt, control }, user) =>
      controlTrainingRun(model, runId, attempt, control, user),
  }),
];
