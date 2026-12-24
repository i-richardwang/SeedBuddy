import { z } from "zod";

import { versionImpactSchema } from "../../domain/experiments/version-preview";
import { modelCommands } from "../../domain/models/commands";
import {
  modelRefSchema,
  modelSchema,
  modelVersionRefSchema,
  modelVersionSchema,
} from "../../domain/models/schema";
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
import { versionImpactDetail } from "../queries/public";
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
    ...modelCommands.create,
    transaction: "operation",
    description:
      "Create a model with fixed classes, optional defaults for what new experiments count (`numeratorClasses`) and divide by (`denominatorClasses`), each every class when omitted, and `area` (`dish` or `image`). Can be used for observations and annotation immediately before any trained version exists.",
    handler: (input, db) => createModel(input, db),
  }),
  command({
    ...modelCommands.updateSettings,
    transaction: "operation",
    description:
      "Update the `numeratorClasses` and `denominatorClasses` new experiments start with, `area` (`dish` or `image`), and AI annotation instructions/tiling. Classes remain immutable; existing experiments, runs, snapshots, and versions keep their prior settings.",
    handler: (input, db) => setModelSettings(input, db),
  }),
  command({
    ...modelCommands.delete,
    transaction: "operation",
    description:
      "Delete a model that has no versions, experiments, reviews, samples, or runs.",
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
    ...modelCommands.prepareUpload,
    transaction: "service",
    description:
      "Validate a model bundle and reserve an idempotent upload. Send weight bytes to uploadPath with a models-scoped API key or OAuth bearer token, then call register-model-upload. Does not activate the model.",
    handler: ({ model, bundle }) => prepareModelUpload(model, bundle),
  }),
  command({
    ...modelCommands.registerUpload,
    transaction: "service",
    description:
      "Register uploaded weights as an immutable model version without training or changing the current version",
    handler: ({ uploadId, history }) => importModelUpload(uploadId, history),
  }),
  command({
    ...modelCommands.retireVersion,
    transaction: "operation",
    description:
      "Retire a non-current version while preserving its historical readings.",
    handler: (input, db) => retireModelVersion(input, db),
  }),
  command({
    ...modelCommands.restoreVersion,
    transaction: "operation",
    description: "Restore a retired version with available weights.",
    handler: (input, db) => restoreModelVersion(input, db),
  }),
  query({
    scopes: ["models"],
    name: "preview-model-version-impact",
    description:
      "Preview what `use-model-version` would change, without changing anything, for every experiment that follows the model's default. `coverage` says how many unconfirmed photos the version has read (`previewed`) of all (`total`); the rest keep today's reading here and are read only after the switch. `missingClasses` are classes the experiment's measurement needs and the version cannot find, known before it reads anything: such photos lose their count or rate. For `count` and `rate`, `changed`, `lost` and `gained` count units on a day; `meanShift` is the furthest a treatment mean moves, null when no mean stands on both sides, which is not the same as no change; `meansLost` and `meansGained` count treatment means. `preview` is null until the version has read a photo.",
    input: modelVersionRefSchema,
    output: versionImpactSchema,
    handler: ({ model, version }) => versionImpactDetail(model, version),
  }),
  command({
    ...modelCommands.useVersion,
    transaction: "service",
    description:
      "Select an existing model version for inference. Does not train; selecting an earlier version rolls back the choice.",
    handler: async (input) => {
      await setCurrentVersion(input);
      return null;
    },
  }),
];
