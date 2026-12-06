import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { resourceIdSchema } from "../domain/identifiers/schema";
import { modelRefSchema } from "../domain/models/schema";
import { trainingOverridesSchema } from "../domain/training/parameters";
import {
  resolveTrainingRecipe,
  trainingPresetIdSchema,
} from "../domain/training/recipes";
import { trainingControlSchema } from "../domain/training/schema";
import {
  scopedTrainingCounts,
  trainingRecordDetail,
} from "../server/queries/public";
import {
  controlTrainingRun,
  createTrainingRun as createTrainingRunService,
} from "../server/training/public";
import { requireAccount } from "./access";

export const getTrainingCounts = createServerFn({ method: "GET" })
  .validator(modelRefSchema.extend({ tags: z.array(z.uuid()) }))
  .handler(({ data }) => scopedTrainingCounts(data.model, data.tags));

export const getTrainingRecord = createServerFn({ method: "GET" })
  .validator(
    z.strictObject({ model: resourceIdSchema, runId: resourceIdSchema }),
  )
  .handler(async ({ data }) =>
    trainingRecordDetail(data.model, data.runId, (await requireAccount()).id),
  );

export const createTrainingRun = createServerFn({ method: "POST" })
  .validator(
    modelRefSchema.extend({
      tags: z.array(z.uuid()).optional(),
      presetId: trainingPresetIdSchema,
      overrides: trainingOverridesSchema,
      targetWorkerId: resourceIdSchema.nullable(),
    }),
  )
  .handler(async ({ data }) =>
    createTrainingRunService(
      data.model,
      {
        tagIds: data.tags,
        recipe: resolveTrainingRecipe(data.presetId, data.overrides),
        targetWorkerId: data.targetWorkerId,
      },
      (await requireAccount()).id,
    ),
  );

export const updateTrainingRun = createServerFn({ method: "POST" })
  .validator(
    modelRefSchema.extend({
      runId: resourceIdSchema,
      attempt: z.int().nonnegative(),
      control: trainingControlSchema,
    }),
  )
  .handler(async ({ data }) =>
    controlTrainingRun(
      data.model,
      data.runId,
      data.attempt,
      data.control,
      (await requireAccount()).id,
    ),
  );
