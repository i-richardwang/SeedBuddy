import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { modelCommands } from "../domain/models/commands";
import { MODEL_TABS } from "../domain/models/read-model";
import { modelRefSchema, modelVersionRefSchema } from "../domain/models/schema";
import {
  createModel as createModelService,
  deleteModel,
  prepareModelUpload as prepareUpload,
  restoreModelVersion as restore,
  retireModelVersion as retire,
  setCurrentVersion,
  setModelSettings,
} from "../server/models/public";
import {
  listModelOverviews,
  modelDetail,
  modelOptions,
  readModelStamp,
  versionComparisonDetail,
} from "../server/queries/public";
import { importModelUpload } from "../server/training/public";
import { signedIn } from "./access";

export const getModels = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(() => listModelOverviews());

export const getModelDetail = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    modelRefSchema.extend({
      tab: z.enum(MODEL_TABS).optional(),
      task: z.uuid().optional(),
    }),
  )
  .handler(async ({ data, context }) =>
    modelDetail(
      data.model,
      context.user.id,
      undefined,
      data.tab ?? "versions",
      data.task,
    ),
  );

export const getModelStamp = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(modelRefSchema.extend({ tab: z.enum(MODEL_TABS) }))
  .handler(({ data }) => readModelStamp(data.model, data.tab));

export const getVersionComparison = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(modelVersionRefSchema)
  .handler(({ data }) => versionComparisonDetail(data.model, data.version));

export const updateCurrentVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.useVersion.input)
  .handler(({ data }) => setCurrentVersion(data));

export const retireModelVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.retireVersion.input)
  .handler(({ data }) => retire(data));
export const restoreModelVersion = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.restoreVersion.input)
  .handler(({ data }) => restore(data));
export const prepareModelUpload = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.prepareUpload.input)
  .handler(({ data }) => prepareUpload(data.model, data.bundle));
export const registerUploadedModel = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.registerUpload.input)
  .handler(({ data }) => importModelUpload(data.uploadId, data.history));

export const createModel = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.create.input)
  .handler(({ data }) => createModelService(data));

export const updateModelSettings = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.updateSettings.input)
  .handler(({ data }) => setModelSettings(data));

export const removeModel = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(modelCommands.delete.input)
  .handler(async ({ data }) => {
    await deleteModel(data);
  });
export const getModelOptions = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(() => modelOptions());
