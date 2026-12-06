import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { annotationRefSchema } from "../domain/annotation/schema";
import { resourceIdSchema } from "../domain/identifiers/schema";
import { classNameSchema } from "../domain/models/classes";
import { cancelAnnotationRun } from "../server/annotation-runs/public";
import {
  adoptClearSuggestions,
  decideImageSuggestions,
  rejectImageScan,
  revertChangeset as revertBatch,
} from "../server/annotations/public";
import { requireAccount } from "./access";

export const cancelReviewRun = createServerFn({ method: "POST" })
  .validator(z.strictObject({ ref: annotationRefSchema, runId: z.uuid() }))
  .handler(async ({ data }) => {
    await requireAccount();
    await cancelAnnotationRun(data.ref, data.runId);
  });

export const revertChangeset = createServerFn({ method: "POST" })
  .validator(z.strictObject({ id: z.uuid() }))
  .handler(async ({ data }) =>
    revertBatch(data.id, (await requireAccount()).id),
  );

export const updateImageSuggestions = createServerFn({ method: "POST" })
  .validator(
    z
      .strictObject({
        ref: annotationRefSchema,
        scope: z.enum(["focused", "bulk"]),
        ids: z.array(z.uuid()).min(1),
        expectedRevisionId: z.uuid().nullable(),
        kind: z.enum(["apply", "reject"]),
        reclassify: classNameSchema.optional(),
      })
      .refine(
        (data) =>
          (data.scope !== "focused" || data.ids.length === 1) &&
          (!data.reclassify ||
            (data.kind === "apply" && data.scope === "focused")),
      ),
  )
  .handler(async ({ data }) =>
    decideImageSuggestions(data.ref, (await requireAccount()).id, data),
  );

export const rejectScan = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      ref: annotationRefSchema,
      changesetId: z.uuid(),
      expectedRevisionId: z.uuid().nullable(),
    }),
  )
  .handler(async ({ data }) =>
    rejectImageScan(
      data.ref,
      data.changesetId,
      data.expectedRevisionId,
      (await requireAccount()).id,
    ),
  );

export const acceptClearSuggestions = createServerFn({ method: "POST" })
  .validator(z.strictObject({ modelId: resourceIdSchema }))
  .handler(async ({ data }) => {
    const actor = (await requireAccount()).id;
    return adoptClearSuggestions(data.modelId, actor);
  });
