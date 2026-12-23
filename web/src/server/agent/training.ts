import { z } from "zod";

import { resourceIdSchema } from "../../domain/identifiers/schema";
import { modelRefSchema } from "../../domain/models/schema";
import { trainingCommands } from "../../domain/training/commands";
import { TrainingRunNotFoundError } from "../../domain/training/errors";
import {
  observedEpochSchema,
  offlineRunSchema,
} from "../../domain/training/history";
import { trainingPresetIdSchema } from "../../domain/training/recipes";
import { trainingRunSchema } from "../../domain/training/schema";
import { workerHardwareSchema } from "../../domain/workers/schema";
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
      "List shared Workers and the caller's personal Workers with online status and their last reported hardware.",
    input: z.strictObject({}),
    output: z.array(
      z.strictObject({
        workerId: resourceIdSchema,
        online: z.boolean(),
        personal: z.boolean(),
        hardware: workerHardwareSchema.nullable(),
      }),
    ),
    handler: (_input, user) => listTrainingWorkerOverviews(user),
  }),
  command({
    ...trainingCommands.startRun,
    transaction: "service",
    description:
      "Queue training on a frozen snapshot of confirmed samples in the optional tag scope. Pass a preset (standard by default, or fast) with optional overrides, or pass a complete recipe alone. Set targetWorkerId to null for any shared Worker or choose one from list-training-workers.",
    handler: ({ model, ...request }, user) =>
      createTrainingRun(model, request, user),
  }),
  command({
    ...trainingCommands.importRecord,
    transaction: "operation",
    description:
      "Import measured epochs for an existing imported model version, or record an independent run using its ID, recipe and external corpus. Repeated metrics must agree.",
    handler: (input, db) => importTrainingRecord(input, db),
  }),
  query({
    scopes: ["models"],
    name: "get-training-run",
    description:
      "Read training state, current execution identity and epoch metrics",
    input: z.strictObject({ runId: resourceIdSchema }),
    output: z.discriminatedUnion("kind", [
      trainingRunSchema.extend({
        ...historyFields,
        scopeLabel: z.string(),
        preset: trainingPresetIdSchema.nullable(),
      }),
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
        ? {
            ...history.run,
            epochs,
            outputs,
            scopeLabel: history.scopeLabel,
            preset: history.presetId,
          }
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
    ...trainingCommands.controlRun,
    transaction: "service",
    description:
      "Pause, cancel, or resume a training run against its current attempt number. Resume can target another eligible Worker or pass restart to discard local checkpoints.",
    handler: ({ model, runId, attempt, control }, user) =>
      controlTrainingRun(model, runId, attempt, control, user),
  }),
];
