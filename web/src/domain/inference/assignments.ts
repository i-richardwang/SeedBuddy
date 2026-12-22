import { z } from "zod";

import { resourceIdSchema } from "../identifiers/schema";
import { imageCoverageSchema } from "../images/coverage";
import { imageDigestSchema } from "../images/schema";
import { classListSchema } from "../models/classes";
import { type ModelVersion, modelArtifactSchema } from "../models/schema";
import { timestampSchema } from "../time";

export const inferenceModelManifestSchema = z.strictObject({
  modelVersionId: resourceIdSchema,
  classes: classListSchema,
  artifact: modelArtifactSchema,
});

/** Null `coverage` runs inference on the whole image; `dish` versions use the image's dish crop. */
export const inferenceAssignmentSchema = z.strictObject({
  manifest: inferenceModelManifestSchema,
  image: imageDigestSchema,
  coverage: imageCoverageSchema.nullable(),
  attempt: z.number().int().positive(),
  deadlineAt: timestampSchema,
  serverTime: timestampSchema,
});

export const inferenceTargetSchema = z.strictObject({
  versionId: resourceIdSchema,
  digest: imageDigestSchema,
});

type InferenceModelManifest = z.infer<typeof inferenceModelManifestSchema>;

export function inferenceModelManifest(
  version: Pick<ModelVersion, "id" | "classes" | "artifact">,
): InferenceModelManifest {
  return inferenceModelManifestSchema.parse({
    modelVersionId: version.id,
    classes: version.classes,
    artifact: version.artifact,
  });
}

export type InferenceTarget = z.infer<typeof inferenceTargetSchema>;
