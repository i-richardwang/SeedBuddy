import { z } from "zod";

import { defineCommand } from "../commands";
import { resourceIdSchema } from "../identifiers/schema";
import { modelRefSchema } from "../models/schema";
import { recordImportSchema } from "./history";
import { trainingOverridesSchema } from "./parameters";
import { trainingPresetIdSchema } from "./recipes";
import {
  trainingControlSchema,
  trainingRecipeSchema,
  trainingRunSchema,
} from "./schema";

export const startTrainingRunSchema = modelRefSchema
  .extend({
    tagIds: z.array(z.uuid()).optional(),
    recipe: trainingRecipeSchema.optional(),
    preset: trainingPresetIdSchema.optional(),
    overrides: trainingOverridesSchema.optional(),
    targetWorkerId: resourceIdSchema.nullable(),
  })
  .refine(
    ({ recipe, preset, overrides }) =>
      !recipe || (preset === undefined && overrides === undefined),
    "Pass either a complete recipe or a preset with overrides",
  );
export type StartTrainingRun = z.infer<typeof startTrainingRunSchema>;

const controlTrainingRunSchema = modelRefSchema.extend({
  runId: resourceIdSchema,
  attempt: z.int().nonnegative(),
  control: trainingControlSchema,
});

export const trainingCommands = {
  startRun: defineCommand({
    name: "start-training-run",
    scopes: ["models"],
    destructive: false,
    input: startTrainingRunSchema,
    output: trainingRunSchema,
  }),
  importRecord: defineCommand({
    name: "import-training-record",
    scopes: ["models"],
    destructive: false,
    input: recordImportSchema,
    output: z.strictObject({ runId: resourceIdSchema }),
  }),
  controlRun: defineCommand({
    name: "control-training-run",
    scopes: ["models"],
    destructive: true,
    input: controlTrainingRunSchema,
    output: trainingRunSchema,
  }),
};
