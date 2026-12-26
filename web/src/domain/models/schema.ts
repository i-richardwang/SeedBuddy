import { z } from "zod";

import { canonicalJson } from "../../lib/json/canonical";
import { resourceIdSchema, sha256Schema } from "../identifiers/schema";
import { timestampSchema } from "../time";
import {
  detectionValidationSchema,
  trainingRecipeSchema,
} from "../training/schema";
import {
  annotationRegionSchema,
  DEFAULT_ANNOTATION_REGION,
} from "./annotation";
import { type ModelArea, modelAreaSchema } from "./area";
import { bundleProvenanceSchema } from "./bundle";
import { classesAmong, classListSchema } from "./classes";
import { inferenceSettingsSchema } from "./inference";

const modelAnnotationFields = annotationRegionSchema.extend({
  instructions: z.string().trim(),
});
const modelAnnotationSchema = modelAnnotationFields.refine(
  (v) => v.halo <= v.coreSize,
  "Context cannot exceed core size",
);

export const DEFAULT_MODEL_ANNOTATION = {
  instructions: "",
  ...DEFAULT_ANNOTATION_REGION,
} satisfies ModelAnnotation;

export const DEFAULT_MODEL_AREA = "image" satisfies ModelArea;

export const modelSchema = z
  .strictObject({
    id: resourceIdSchema,
    name: z.string().min(1),
    classes: classListSchema,
    /** What a new experiment counts, and what it divides that count by, unless it says otherwise. */
    numeratorClasses: classListSchema,
    denominatorClasses: classListSchema,
    area: modelAreaSchema,
    annotation: modelAnnotationSchema,
  })
  .refine((model) => classesAmong(model.numeratorClasses, model.classes), {
    path: ["numeratorClasses"],
    message: "Numerator classes must be the model's, in the model's order",
  })
  .refine((model) => classesAmong(model.denominatorClasses, model.classes), {
    path: ["denominatorClasses"],
    message: "Denominator classes must be the model's, in the model's order",
  });

export const modelRequestSchema = z
  .strictObject({
    id: resourceIdSchema,
    name: z.string().min(1),
    classes: classListSchema,
    numeratorClasses: classListSchema.optional(),
    denominatorClasses: classListSchema.optional(),
    area: modelAreaSchema.optional(),
    annotation: modelAnnotationFields.partial().optional(),
  })
  .refine(
    ({ annotation }) =>
      (annotation?.halo ?? DEFAULT_MODEL_ANNOTATION.halo) <=
      (annotation?.coreSize ?? DEFAULT_MODEL_ANNOTATION.coreSize),
    {
      path: ["annotation"],
      message: "Context cannot exceed core size",
    },
  );

/** Applies only to newly created experiments, snapshots, and runs; existing records keep their prior settings. */
export const modelSettingsRequestSchema = z.strictObject({
  model: resourceIdSchema,
  numeratorClasses: classListSchema,
  denominatorClasses: classListSchema,
  area: modelAreaSchema,
  annotation: modelAnnotationSchema,
});

export const modelRefSchema = z.strictObject({ model: resourceIdSchema });

export const modelVersionRefSchema = z.strictObject({
  model: resourceIdSchema,
  version: resourceIdSchema,
});

export const modelArtifactSchema = z.strictObject({
  kind: z.literal("ultralytics"),
  legacyDigest: z.literal(true).optional(),
  digest: sha256Schema,
  weights: z.strictObject({
    digest: sha256Schema,
    bytes: z.int().positive(),
  }),
  inference: inferenceSettingsSchema,
  validation: detectionValidationSchema,
  training: trainingRecipeSchema,
});

const modelVersionIdentity = {
  retiredAt: timestampSchema.nullable().default(null),
  id: resourceIdSchema,
  modelId: resourceIdSchema,
  /** Subset of the model's `classes`, preserved in the model's declared order. */
  classes: classListSchema,
  createdAt: timestampSchema,
};

export const modelVersionSchema = z.union([
  z.strictObject({
    ...modelVersionIdentity,
    source: z.strictObject({
      kind: z.literal("retired"),
      definition: resourceIdSchema,
    }),
    artifact: z.null(),
  }),
  z.strictObject({
    ...modelVersionIdentity,
    source: z.strictObject({
      kind: z.literal("training_run"),
      trainingRunId: resourceIdSchema,
      trainingAttempt: z.int().positive(),
      snapshotId: resourceIdSchema,
    }),
    artifact: modelArtifactSchema,
  }),
  z.strictObject({
    ...modelVersionIdentity,
    source: z.strictObject({
      kind: z.literal("import"),
      bundleDigest: sha256Schema,
      provenance: bundleProvenanceSchema,
      historicalEvaluation: z
        .object({
          description: z.string(),
          calibration: z.string(),
          metrics: z.record(z.string(), z.number()),
        })
        .optional(),
    }),
    artifact: modelArtifactSchema,
  }),
]);

export type Model = z.infer<typeof modelSchema>;
export type ModelAnnotation = z.infer<typeof modelAnnotationSchema>;
export type ModelRequest = z.infer<typeof modelRequestSchema>;
export type ModelSettingsRequest = z.infer<typeof modelSettingsRequestSchema>;
export type ModelRef = z.infer<typeof modelRefSchema>;
export type ModelVersionRef = z.infer<typeof modelVersionRefSchema>;
export type ModelVersion = z.infer<typeof modelVersionSchema>;
export type ModelArtifact = z.infer<typeof modelArtifactSchema>;

export function sameModel(left: Model, right: Model): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function sameModelVersion(
  left: ModelVersion,
  right: ModelVersion,
): boolean {
  return (
    canonicalJson({ ...left, retiredAt: null }) ===
    canonicalJson({ ...right, retiredAt: null })
  );
}
