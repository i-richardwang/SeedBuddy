import { z } from "zod";

import { resourceIdSchema } from "../identifiers/schema";
import { classNameSchema } from "../models/classes";
import { annotationInstanceSchema, annotationRefSchema } from "./schema";

/** Decisions a person makes in the workbench. Agents propose changes and never take these. */
const observedRevision = { expectedRevisionId: z.uuid().nullable() };

export const annotationSaveSchema = z.strictObject({
  ref: annotationRefSchema,
  instances: z.array(annotationInstanceSchema),
  ...observedRevision,
  decision: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("save"),
      complete: z.boolean(),
      settleScanId: z.uuid().optional(),
    }),
    z.strictObject({
      kind: z.literal("confirmScan"),
      changesetId: z.uuid(),
      opIds: z.array(z.uuid()),
    }),
  ]),
});

export type AnnotationSave = z.infer<typeof annotationSaveSchema>;

export const annotationRevisionRefSchema = annotationRefSchema.extend({
  revisionId: z.uuid(),
});
export const annotationRestoreSchema =
  annotationRevisionRefSchema.extend(observedRevision);

export const suggestionDecisionSchema = z
  .strictObject({
    ref: annotationRefSchema,
    scope: z.enum(["focused", "bulk"]),
    ids: z.array(z.uuid()).min(1),
    ...observedRevision,
    kind: z.enum(["apply", "reject"]),
    reclassify: classNameSchema.optional(),
  })
  .refine(
    (data) =>
      (data.scope !== "focused" || data.ids.length === 1) &&
      (!data.reclassify || (data.kind === "apply" && data.scope === "focused")),
  );

export const scanRejectionSchema = z.strictObject({
  ref: annotationRefSchema,
  changesetId: z.uuid(),
  ...observedRevision,
});

export const clearSuggestionsAdoptionSchema = z.strictObject({
  modelId: resourceIdSchema,
});

export const changesetRevertSchema = z.strictObject({ id: z.uuid() });

export const reviewRunCancellationSchema = z.strictObject({
  ref: annotationRefSchema,
  runId: z.uuid(),
});
