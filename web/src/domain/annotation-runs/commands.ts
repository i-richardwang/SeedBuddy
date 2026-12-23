import { z } from "zod";

import { agentAnnotationRefSchema } from "../annotation/schema";
import { defineCommand } from "../commands";
import { imageRectangleSchema } from "../images/geometry";
import { annotationProgressSchema, annotationRunRequestSchema } from "./schema";
import { annotationPreviewSchema, annotationSubmitSchema } from "./tasks";

export const annotationRunRefSchema = z.strictObject({
  ref: agentAnnotationRefSchema,
});
const taskProgressSchema = z.object({
  taskId: z.string(),
  ...annotationProgressSchema.shape,
});
export const annotationViewSchema = z.looseObject({
  contextId: z.string(),
  regionId: z.string(),
  core: imageRectangleSchema,
  patch: imageRectangleSchema,
});

export const annotationRunCommands = {
  start: defineCommand({
    name: "annotation-start",
    scopes: ["annotation"],
    destructive: false,
    input: annotationRunRequestSchema.extend({ ref: agentAnnotationRefSchema }),
    output: z.strictObject({ progress: annotationProgressSchema }),
  }),
  next: defineCommand({
    name: "annotation-next",
    scopes: ["annotation"],
    destructive: false,
    input: annotationRunRefSchema,
    output: taskProgressSchema,
  }),
  cancel: defineCommand({
    name: "annotation-cancel",
    scopes: ["annotation"],
    destructive: true,
    input: annotationRunRefSchema,
    output: z.strictObject({ cancelled: z.literal(true) }),
  }),
  preview: defineCommand({
    name: "annotation-preview",
    scopes: ["annotation"],
    destructive: false,
    input: annotationPreviewSchema,
    output: annotationViewSchema.extend({ proposalId: z.string() }),
  }),
  submit: defineCommand({
    name: "annotation-submit",
    scopes: ["annotation"],
    destructive: false,
    idempotent: true,
    input: annotationSubmitSchema,
    output: taskProgressSchema.extend({
      accepted: z.literal(true),
      status: z.enum(["running", "succeeded"]),
      changesetId: z.uuid().optional(),
    }),
  }),
};
