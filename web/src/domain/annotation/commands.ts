import { z } from "zod";

import { defineCommand } from "../commands";
import { resourceIdSchema } from "../identifiers/schema";
import { imageDigestSchema } from "../images/schema";
import { IMAGE_SPLITS } from "../training/schema";
import {
  operationStatuses,
  scanStatuses,
  semanticOpSchema,
} from "./changesets";
import { annotationInstanceSchema } from "./schema";

export const changesetRefSchema = z.strictObject({ changesetId: z.uuid() });
export const changesetSchema = z.strictObject({
  changesetId: z.uuid(),
  modelId: resourceIdSchema,
  title: z.string(),
  actor: z.string(),
  frozen: z.boolean(),
  createdAt: z.iso.datetime(),
});
const member = z.object({ changesetId: z.uuid(), imageId: imageDigestSchema });
const instances = z.array(annotationInstanceSchema);
const delta = z.object({ before: instances, after: instances });
export const changesetDetailSchema = z.strictObject({
  batch: changesetSchema,
  images: z.array(
    member.extend({
      baseRevisionId: z.uuid().nullable(),
      scanStatus: z.enum(scanStatuses).nullable(),
      confirmedRevisionId: z.uuid().nullable(),
      revisionId: z.uuid().nullable(),
      complete: z.boolean(),
      filename: z.string(),
      fullScan: z.boolean(),
    }),
  ),
  ops: z.array(
    member.extend({
      id: z.uuid(),
      position: z.int(),
      op: semanticOpSchema,
      delta,
      appliedRevisionId: z.uuid().nullable(),
      appliedDelta: delta.nullable(),
      status: z.enum(operationStatuses),
      decidedBy: z.string().nullable(),
      conflict: z.string().nullable(),
    }),
  ),
  memberships: z.array(
    z.object({
      imageId: imageDigestSchema,
      split: z.enum(IMAGE_SPLITS),
      filename: z.string(),
    }),
  ),
  cells: z.array(
    z.object({
      imageId: imageDigestSchema,
      experiment: z.string(),
      unit: z.string(),
      observation: z.string(),
      filename: z.string(),
    }),
  ),
  receipts: z.array(
    z.object({
      opId: z.uuid().nullable(),
      actor: z.string(),
      source: z.string(),
      revisionId: z.uuid(),
      at: z.iso.datetime(),
    }),
  ),
});

/** How agents propose calibration. A person decides what becomes canonical. */
export const changesetCommands = {
  create: defineCommand({
    name: "changeset-create",
    scopes: ["annotation"],
    destructive: false,
    input: z.strictObject({
      model: resourceIdSchema,
      title: z.string().trim().min(1).max(160),
    }),
    output: changesetSchema,
  }),
  append: defineCommand({
    name: "changeset-append",
    scopes: ["annotation"],
    destructive: false,
    input: changesetRefSchema.extend({
      digest: imageDigestSchema,
      baseRevisionId: z.uuid().nullable(),
      ops: z.array(semanticOpSchema).min(1).max(1000),
    }),
    output: z.strictObject({
      changesetId: z.uuid(),
      opIds: z.array(z.uuid()),
    }),
  }),
  submit: defineCommand({
    name: "changeset-submit",
    scopes: ["annotation"],
    destructive: false,
    idempotent: true,
    input: changesetRefSchema,
    output: changesetDetailSchema,
  }),
  cancel: defineCommand({
    name: "changeset-cancel",
    scopes: ["annotation"],
    destructive: true,
    input: changesetRefSchema,
    output: z.strictObject({
      cancelled: z.literal(true),
      changesetId: z.uuid(),
    }),
  }),
};
