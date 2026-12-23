import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  annotationRestoreSchema,
  annotationRevisionRefSchema,
  annotationSaveSchema,
} from "../domain/annotation/requests";
import { annotationRefSchema } from "../domain/annotation/schema";
import { sampleFiltersSchema } from "../domain/corpus/filters";
import { resourceIdSchema } from "../domain/identifiers/schema";
import { inferenceCommands } from "../domain/inference/commands";
import {
  restoreAnnotationRevision,
  storeAnnotation,
} from "../server/annotations/public";
import { syncReviewedSamples } from "../server/corpus/public";
import { retryInferenceTask } from "../server/inference/public";
import {
  annotationHistory,
  annotationImage,
  annotationImageStamp,
  annotationRevision,
} from "../server/queries/public";
import { signedIn } from "./access";

export const saveAnnotation = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(annotationSaveSchema)
  .handler(async ({ data, context }) => {
    const saved = await storeAnnotation(
      data.ref,
      data.instances,
      data.expectedRevisionId,
      context.user.id,
      data.decision,
    );
    await syncReviewedSamples(data.ref.modelId);
    return saved;
  });

export const getAnnotationImage = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    annotationRefSchema.extend({
      version: resourceIdSchema.optional().catch(undefined),
      queue: z.literal("pending").optional(),
      task: z.uuid().optional(),
      ...sampleFiltersSchema.shape,
    }),
  )
  .handler(async ({ data }) => {
    return annotationImage(data);
  });

export const getAnnotationImageStamp = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    annotationRefSchema.extend({ version: resourceIdSchema.optional() }),
  )
  .handler(({ data }) => annotationImageStamp(data));

export const getAnnotationHistory = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(annotationRefSchema)
  .handler(async ({ data }) => {
    return annotationHistory(data);
  });

export const getAnnotationRevision = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(annotationRevisionRefSchema)
  .handler(async ({ data }) => {
    return annotationRevision(data, data.revisionId);
  });

export const restoreAnnotation = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(annotationRestoreSchema)
  .handler(async ({ data, context }) => {
    const revisionId = await restoreAnnotationRevision(
      data,
      data.revisionId,
      data.expectedRevisionId,
      context.user.id,
    );
    await syncReviewedSamples(data.modelId);
    return { revisionId };
  });

export const retrySampleInference = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(inferenceCommands.retryTask.input)
  .handler(async ({ data }) => {
    await retryInferenceTask(data);
  });
