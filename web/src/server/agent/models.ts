import { z } from "zod";

import {
  modelImportSchema,
  modelUploadRefSchema,
  modelUploadSchema,
} from "../../domain/models/bundle";
import {
  modelRefSchema,
  modelRequestSchema,
  modelSchema,
  modelSettingsRequestSchema,
  modelVersionRefSchema,
  modelVersionSchema,
} from "../../domain/models/schema";
import { historyBatchSchema } from "../../domain/training/history";
import {
  createModel,
  deleteModel,
  listModels,
  listModelVersions,
  prepareModelUpload,
  restoreModelVersion,
  retireModelVersion,
  setCurrentVersion,
  setModelSettings,
} from "../models/public";
import { importModelUpload } from "../training/public";
import { command, query } from "./definition";

export const modelOperations = [
  query({
    scopes: ["models", "annotation"],
    name: "list-models",
    description: "List all models and their declared classes.",
    input: z.strictObject({}),
    output: z.array(modelSchema),
    handler: () => listModels(),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "create-model",
    description:
      "Create a model with fixed classes, optional default `countedClasses`, and `area` (`dish` or `image`). Can be used for observations and annotation immediately before any trained version exists.",
    destructive: false,
    input: modelRequestSchema,
    output: modelSchema,
    handler: (input, db) => createModel(input, db),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "update-model-settings",
    description:
      "Update a model's default `countedClasses`, `area` (`dish` or `image`), and AI annotation instructions/tiling. Classes remain immutable; existing observations, runs, snapshots, and versions keep their prior settings.",
    destructive: true,
    input: modelSettingsRequestSchema,
    output: modelSchema,
    handler: (input, db) => setModelSettings(input, db),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "delete-model",
    description:
      "Delete a model that has no versions, experiments, reviews, samples, or runs.",
    destructive: true,
    input: modelRefSchema,
    output: z.null(),
    handler: (input, db) => deleteModel(input, db),
  }),
  query({
    scopes: ["models"],
    name: "list-model-versions",
    description:
      "List up to 100 newest immutable versions for a recognition model, including locally trained imports",
    input: modelRefSchema,
    output: z.array(modelVersionSchema),
    handler: ({ model }) => listModelVersions(model),
  }),
  command({
    scopes: ["models"],
    transaction: "service",
    name: "prepare-model-upload",
    description:
      "Validate a model bundle and reserve an idempotent upload. Send weight bytes to uploadPath with a models-scoped API key or OAuth bearer token, then call register-model-upload. Does not activate the model.",
    destructive: false,
    input: modelImportSchema,
    output: modelUploadSchema,
    handler: ({ model, bundle }) => prepareModelUpload(model, bundle),
  }),
  command({
    scopes: ["models"],
    transaction: "service",
    name: "register-model-upload",
    description:
      "Register uploaded weights as an immutable model version without training or changing the current version",
    destructive: false,
    input: modelUploadRefSchema.extend({
      history: historyBatchSchema.optional(),
    }),
    output: modelVersionSchema,
    handler: ({ uploadId, history }) => importModelUpload(uploadId, history),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "retire-model-version",
    description:
      "Retire a non-current version while preserving its historical readings.",
    destructive: true,
    input: modelVersionRefSchema,
    output: modelVersionSchema,
    handler: (input, db) => retireModelVersion(input, db),
  }),
  command({
    scopes: ["models"],
    transaction: "operation",
    name: "restore-model-version",
    description: "Restore a retired version with available weights.",
    destructive: false,
    input: modelVersionRefSchema,
    output: modelVersionSchema,
    handler: (input, db) => restoreModelVersion(input, db),
  }),
  command({
    scopes: ["models"],
    transaction: "service",
    name: "use-model-version",
    description:
      "Select an existing model version for inference. Does not train; selecting an earlier version rolls back the choice.",
    destructive: true,
    input: modelVersionRefSchema,
    output: z.null(),
    handler: async (input) => {
      await setCurrentVersion(input);
      return null;
    },
  }),
];
