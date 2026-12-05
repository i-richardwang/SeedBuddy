import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  modelImportSchema,
  modelUploadRefSchema,
} from "../domain/models/bundle";
import { MODEL_TABS } from "../domain/models/read-model";
import {
  modelRefSchema,
  modelRequestSchema,
  modelSettingsRequestSchema,
  modelVersionRefSchema,
} from "../domain/models/schema";
import { historyBatchSchema } from "../domain/training/history";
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
  versionComparisonDetail,
} from "../server/queries/public";
import { importModelUpload } from "../server/training/public";
import { requireAccount } from "./access";

export const getModels = createServerFn({ method: "GET" }).handler(() =>
  listModelOverviews(),
);

export const getModelDetail = createServerFn({ method: "GET" })
  .validator(
    modelRefSchema.extend({
      tab: z.enum(MODEL_TABS).optional(),
      task: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }) =>
    modelDetail(
      data.model,
      (await requireAccount()).id,
      undefined,
      data.tab ?? "versions",
      data.task,
    ),
  );

export const getVersionComparison = createServerFn({ method: "GET" })
  .validator(modelVersionRefSchema)
  .handler(({ data }) => versionComparisonDetail(data.model, data.version));

export const updateCurrentVersion = createServerFn({ method: "POST" })
  .validator(modelVersionRefSchema)
  .handler(({ data }) => setCurrentVersion(data));

export const retireModelVersion = createServerFn({ method: "POST" })
  .validator(modelVersionRefSchema)
  .handler(({ data }) => retire(data));
export const restoreModelVersion = createServerFn({ method: "POST" })
  .validator(modelVersionRefSchema)
  .handler(({ data }) => restore(data));
export const prepareModelUpload = createServerFn({ method: "POST" })
  .validator(modelImportSchema)
  .handler(({ data }) => prepareUpload(data.model, data.bundle));
export const registerUploadedModel = createServerFn({ method: "POST" })
  .validator(
    modelUploadRefSchema.extend({ history: historyBatchSchema.optional() }),
  )
  .handler(({ data }) => importModelUpload(data.uploadId, data.history));

export const createModel = createServerFn({ method: "POST" })
  .validator(modelRequestSchema)
  .handler(({ data }) => createModelService(data));

export const updateModelSettings = createServerFn({ method: "POST" })
  .validator(modelSettingsRequestSchema)
  .handler(({ data }) => setModelSettings(data));

export const removeModel = createServerFn({ method: "POST" })
  .validator(modelRefSchema)
  .handler(async ({ data }) => {
    await deleteModel(data);
  });
export const getModelOptions = createServerFn({ method: "GET" }).handler(() =>
  modelOptions(),
);
