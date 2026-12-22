import { z } from "zod";

import { resourceIdSchema, sha256Schema } from "../identifiers/schema";
import { timestampSchema } from "../time";
import { externalCorpusSchema, historyBatchSchema } from "../training/history";
import {
  detectionValidationSchema,
  trainingRecipeSchema,
} from "../training/schema";
import { classListSchema } from "./classes";
import { inferenceSettingsSchema } from "./inference";
import { MAX_MODEL_WEIGHTS_BYTES } from "./transfer";

/** Executable settings supported by the Ultralytics adapter. Unsupported pipelines fail closed. */
export const bundleInferenceSchema = inferenceSettingsSchema.extend({
  imageSize: z.int().positive().max(8192),
  tileSize: z.int().positive().max(8192).optional(),
  maxDetections: z.int().positive().max(10000),
});

export const bundleProvenanceSchema = z.strictObject({
  corpus: externalCorpusSchema,
  selectedEpoch: z.int().positive().nullable(),
  codeRevision: z.string().max(200).nullable(),
  effectiveParameters: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
});

/** Portable, immutable delivery document; weights are transferred separately as bytes. */
export const modelBundleSchema = z.strictObject({
  schemaVersion: z.literal(1),
  classes: classListSchema,
  weights: z.strictObject({
    digest: sha256Schema,
    bytes: z.int().positive().max(MAX_MODEL_WEIGHTS_BYTES),
  }),
  inference: bundleInferenceSchema,
  training: trainingRecipeSchema,
  validation: detectionValidationSchema,
  provenance: bundleProvenanceSchema,
});
export type ModelBundle = z.infer<typeof modelBundleSchema>;

export const modelImportSchema = z.strictObject({
  model: resourceIdSchema,
  bundle: modelBundleSchema,
});
export const modelUploadRefSchema = z.strictObject({
  uploadId: resourceIdSchema,
});
export const registerModelUploadSchema = modelUploadRefSchema.extend({
  history: historyBatchSchema.optional(),
});
export const modelUploadSchema = z.strictObject({
  uploadId: resourceIdSchema,
  uploadPath: z.string(),
  expiresAt: timestampSchema,
});
