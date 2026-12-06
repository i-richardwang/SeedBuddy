import { z } from "zod";

import {
  operationStatuses,
  scanStatuses,
  semanticOpSchema,
} from "../../../domain/annotation/changesets";
import { reviewSchema } from "../../../domain/annotation/readings";
import {
  annotationInstanceSchema,
  annotationRefSchema,
} from "../../../domain/annotation/schema";
import { annotationProgressSchema as progress } from "../../../domain/annotation-runs/schema";
import { resourceIdSchema } from "../../../domain/identifiers/schema";
import { imageRectangleSchema } from "../../../domain/images/geometry";
import { imageDigestSchema } from "../../../domain/images/schema";
import { IMAGE_SPLITS } from "../../../domain/training/schema";

export const toolRefSchema = annotationRefSchema
  .omit({ modelId: true })
  .extend({ model: resourceIdSchema });
const batchSchema = z.strictObject({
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
const detail = z.strictObject({
  batch: batchSchema,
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
const task = z.object({ taskId: z.string(), ...progress.shape });
const cancelled = z.strictObject({ cancelled: z.literal(true) });
const view = z.looseObject({
  contextId: z.string(),
  regionId: z.string(),
  core: imageRectangleSchema,
  patch: imageRectangleSchema,
});
export const annotationOutputs = {
  "changeset-create": batchSchema,
  "changeset-read": detail,
  "changeset-submit": detail,
  "changeset-append": z.strictObject({
    changesetId: z.uuid(),
    opIds: z.array(z.uuid()),
  }),
  "changeset-list": z.strictObject({ changesets: z.array(batchSchema) }),
  "changeset-cancel": cancelled.extend({ changesetId: z.uuid() }),
  "annotation-cancel": cancelled,
  "annotation-read": reviewSchema
    .pick({
      revisionId: true,
      complete: true,
      width: true,
      height: true,
      pendingAi: true,
      pendingScan: true,
      progress: true,
    })
    .extend({
      ref: toolRefSchema,
      review: instances.nullable(),
      detection: instances.nullable(),
      reading: z.enum(["review", "detection"]).nullable(),
    }),
  "annotation-pending": z.strictObject({
    total: z.int(),
    images: z.array(
      z.object({
        filename: z.string(),
        ref: toolRefSchema,
        progress: progress.nullable(),
      }),
    ),
  }),
  "annotation-start": z.strictObject({ progress }),
  "annotation-next": task,
  "annotation-submit": task.extend({
    accepted: z.literal(true),
    status: z.enum(["running", "succeeded"]),
    changesetId: z.uuid().optional(),
  }),
  "annotation-inspect": z.looseObject({
    crop: imageRectangleSchema,
    boxes: z.array(annotationInstanceSchema.extend({ number: z.int() })),
    classes: z.array(z.string()),
    revisionId: z.uuid().nullable(),
    instructions: z.string(),
  }),
  "annotation-context": z.looseObject({
    contextId: z.string(),
    classes: z.array(z.string()),
    instructions: z.string(),
  }),
  "annotation-view": view,
  "annotation-preview": view.extend({ proposalId: z.string() }),
};
