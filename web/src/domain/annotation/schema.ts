import { z } from "zod";

import { resourceIdSchema } from "../identifiers/schema";
import { imageRectangleSchema } from "../images/geometry";
import { imageDigestSchema, imageFrameSchema } from "../images/schema";
import { classNameSchema } from "../models/classes";

export const annotationRefSchema = z.strictObject({
  digest: imageDigestSchema,
  modelId: resourceIdSchema,
});

/** The same pair as agents name it. */
export const agentAnnotationRefSchema = annotationRefSchema
  .omit({ modelId: true })
  .extend({ model: resourceIdSchema });
export type AgentAnnotationRef = z.infer<typeof agentAnnotationRefSchema>;

export type AnnotationRef = z.infer<typeof annotationRefSchema>;

// Active photographic readings use confirmed annotations before detections.
export const REVIEW_SOURCES = ["review", "detection"] as const;

export type ReviewSource = (typeof REVIEW_SOURCES)[number];

export const annotationInstanceSchema = z.strictObject({
  id: z.string().min(1),
  class: classNameSchema,
  bbox: imageRectangleSchema,
});

export const annotationSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    image: imageFrameSchema,
    instances: z.array(annotationInstanceSchema),
  })
  .superRefine((document, context) => {
    const ids = new Set<string>();
    document.instances.forEach((instance, index) => {
      if (ids.has(instance.id)) {
        context.addIssue({
          code: "custom",
          path: ["instances", index, "id"],
          message: `Duplicate instance id: ${instance.id}`,
        });
      }
      ids.add(instance.id);
      const { x, y, width, height } = instance.bbox;
      if (
        x < 0 ||
        y < 0 ||
        x + width > document.image.width ||
        y + height > document.image.height
      ) {
        context.addIssue({
          code: "custom",
          path: ["instances", index, "bbox"],
          message: "Bounding box exceeds image bounds",
        });
      }
    });
  });

export type AnnotationInstance = z.infer<typeof annotationInstanceSchema>;
export type AnnotationDocument = z.infer<typeof annotationSchema>;
export type ImageSize = Pick<AnnotationDocument["image"], "width" | "height">;

export function newInstanceId(): string {
  return crypto.randomUUID();
}
