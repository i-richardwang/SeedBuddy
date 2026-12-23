import { z } from "zod";

import { defineCommand } from "../commands";
import {
  modelImportSchema,
  modelUploadSchema,
  registerModelUploadSchema,
} from "./bundle";
import {
  modelRefSchema,
  modelRequestSchema,
  modelSchema,
  modelSettingsRequestSchema,
  modelVersionRefSchema,
  modelVersionSchema,
} from "./schema";

export const modelCommands = {
  create: defineCommand({
    name: "create-model",
    scopes: ["models"],
    destructive: false,
    input: modelRequestSchema,
    output: modelSchema,
  }),
  updateSettings: defineCommand({
    name: "update-model-settings",
    scopes: ["models"],
    destructive: true,
    input: modelSettingsRequestSchema,
    output: modelSchema,
  }),
  delete: defineCommand({
    name: "delete-model",
    scopes: ["models"],
    destructive: true,
    input: modelRefSchema,
    output: z.null(),
  }),
  prepareUpload: defineCommand({
    name: "prepare-model-upload",
    scopes: ["models"],
    destructive: false,
    input: modelImportSchema,
    output: modelUploadSchema,
  }),
  registerUpload: defineCommand({
    name: "register-model-upload",
    scopes: ["models"],
    destructive: false,
    input: registerModelUploadSchema,
    output: modelVersionSchema,
  }),
  retireVersion: defineCommand({
    name: "retire-model-version",
    scopes: ["models"],
    destructive: true,
    input: modelVersionRefSchema,
    output: modelVersionSchema,
  }),
  restoreVersion: defineCommand({
    name: "restore-model-version",
    scopes: ["models"],
    destructive: false,
    input: modelVersionRefSchema,
    output: modelVersionSchema,
  }),
  useVersion: defineCommand({
    name: "use-model-version",
    scopes: ["models"],
    destructive: true,
    input: modelVersionRefSchema,
    output: z.null(),
  }),
};
