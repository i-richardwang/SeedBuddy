import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { resourceIdSchema } from "../domain/identifiers/schema";
import { modelRefSchema } from "../domain/models/schema";
import { trainingCommands } from "../domain/training/commands";
import {
  readTrainingRunStamp,
  scopedTrainingCounts,
  trainingRecordDetail,
} from "../server/queries/public";
import {
  controlTrainingRun,
  createTrainingRun as createTrainingRunService,
} from "../server/training/public";
import { signedIn } from "./access";

export const getTrainingCounts = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(modelRefSchema.extend({ tags: z.array(z.uuid()) }))
  .handler(({ data }) => scopedTrainingCounts(data.model, data.tags));

export const getTrainingRecord = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    z.strictObject({ model: resourceIdSchema, runId: resourceIdSchema }),
  )
  .handler(async ({ data, context }) =>
    trainingRecordDetail(data.model, data.runId, context.user.id),
  );

export const getTrainingRunStamp = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(modelRefSchema.extend({ runId: resourceIdSchema }))
  .handler(({ data }) => readTrainingRunStamp(data.model, data.runId));

export const createTrainingRun = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(trainingCommands.startRun.input)
  .handler(({ data: { model, ...request }, context }) =>
    createTrainingRunService(model, request, context.user.id),
  );

export const updateTrainingRun = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(trainingCommands.controlRun.input)
  .handler(async ({ data, context }) =>
    controlTrainingRun(
      data.model,
      data.runId,
      data.attempt,
      data.control,
      context.user.id,
    ),
  );
