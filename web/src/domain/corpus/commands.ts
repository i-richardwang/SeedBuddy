import { z } from "zod";

import { defineCommand } from "../commands";
import {
  addSamplesSchema,
  createTagSchema,
  renameTagSchema,
  sampleSelectionSchema,
  sampleSourceSchema,
  splitSchema,
  tagRefSchema,
  tagSchema,
  tagSelectionSchema,
} from "./schema";

export const corpusCommands = {
  addSamples: defineCommand({
    name: "add-model-samples",
    scopes: ["models"],
    destructive: false,
    input: addSamplesSchema,
    output: z.strictObject({ added: z.int(), existing: z.int() }),
  }),
  removeSamples: defineCommand({
    name: "remove-model-samples",
    scopes: ["models"],
    destructive: true,
    input: sampleSelectionSchema,
    output: z.strictObject({ removed: z.int(), absent: z.int() }),
  }),
  setSplit: defineCommand({
    name: "set-sample-split",
    scopes: ["models"],
    destructive: true,
    input: splitSchema,
    output: z.strictObject({ updated: z.int() }),
  }),
  setSource: defineCommand({
    name: "set-model-sample-source",
    scopes: ["models"],
    destructive: true,
    input: sampleSourceSchema,
    output: z.strictObject({ added: z.int() }),
  }),
  createTag: defineCommand({
    name: "create-model-tag",
    scopes: ["models"],
    destructive: false,
    input: createTagSchema,
    output: tagSchema,
  }),
  renameTag: defineCommand({
    name: "rename-model-tag",
    scopes: ["models"],
    destructive: true,
    input: renameTagSchema,
    output: tagSchema,
  }),
  deleteTag: defineCommand({
    name: "delete-model-tag",
    scopes: ["models"],
    destructive: true,
    input: tagRefSchema,
    output: z.null(),
  }),
  tagSamples: defineCommand({
    name: "tag-model-samples",
    scopes: ["models"],
    destructive: false,
    input: tagSelectionSchema,
    output: z.null(),
  }),
  untagSamples: defineCommand({
    name: "untag-model-samples",
    scopes: ["models"],
    destructive: true,
    input: tagSelectionSchema,
    output: z.null(),
  }),
};
