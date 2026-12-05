import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  annotationInstanceSchema,
  annotationRefSchema,
} from "../domain/annotation/schema";
import { sampleFiltersSchema } from "../domain/corpus/filters";
import { resourceIdSchema } from "../domain/identifiers/schema";
import { inferenceTargetSchema } from "../domain/inference/assignments";
import {
  confirmImageScan,
  restoreAnnotationRevision,
  storeAnnotation,
} from "../server/annotations/public";
import { retryInferenceTask } from "../server/inference/public";
import {
  annotationHistory,
  annotationImage,
  annotationRevision,
} from "../server/queries/public";
import { requireAccount } from "./access";
export const saveAnnotation = createServerFn({ method: "POST" })
  .validator(
    z.strictObject({
      ref: annotationRefSchema,
      instances: z.array(annotationInstanceSchema),
      expectedRevisionId: z.uuid().nullable(),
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
    }),
  )
  .handler(async ({ data }) => {
    const actor = (await requireAccount()).id;
    if (data.decision.kind === "confirmScan") {
      const result = await confirmImageScan(data.ref, actor, {
        ...data.decision,
        instances: data.instances,
        expectedRevisionId: data.expectedRevisionId,
      });
      return { status: "saved" as const, ...result };
    }
    return storeAnnotation(
      data.ref,
      data.instances,
      data.expectedRevisionId,
      actor,
      data.decision.complete,
      data.decision.settleScanId,
    );
  });

export const getAnnotationImage = createServerFn({ method: "GET" })
  .validator(
    annotationRefSchema.extend({
      version: resourceIdSchema.optional().catch(undefined),
      queue: z.literal("pending").optional(),
      task: z.uuid().optional(),
      ...sampleFiltersSchema.shape,
    }),
  )
  .handler(async ({ data }) => {
    await requireAccount();
    return annotationImage(data);
  });

const revisionRequest = annotationRefSchema.extend({ revisionId: z.uuid() });

export const getAnnotationHistory = createServerFn({ method: "GET" })
  .validator(annotationRefSchema)
  .handler(async ({ data }) => {
    await requireAccount();
    return annotationHistory(data);
  });

export const getAnnotationRevision = createServerFn({ method: "GET" })
  .validator(revisionRequest)
  .handler(async ({ data }) => {
    await requireAccount();
    return annotationRevision(data, data.revisionId);
  });

export const restoreAnnotation = createServerFn({ method: "POST" })
  .validator(
    revisionRequest.extend({ expectedRevisionId: z.uuid().nullable() }),
  )
  .handler(async ({ data }) => ({
    revisionId: await restoreAnnotationRevision(
      data,
      data.revisionId,
      data.expectedRevisionId,
      (await requireAccount()).id,
    ),
  }));

export const retrySampleInference = createServerFn({ method: "POST" })
  .validator(inferenceTargetSchema)
  .handler(async ({ data }) => {
    await requireAccount();
    await retryInferenceTask(data);
  });
