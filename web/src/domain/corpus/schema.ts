import { z } from "zod";

import {
  observationImageRefSchema,
  observationRefSchema,
} from "../experiments/schema";
import { imageDigestSchema } from "../images/schema";
import { modelRefSchema } from "../models/schema";
import { IMAGE_SPLITS } from "../training/schema";

export const tagNameSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => [...value].length <= 80,
    "Tag must contain at most 80 characters",
  )
  .meta({ maxLength: 80 });
export const tagSchema = z.strictObject({ id: z.uuid(), name: tagNameSchema });
export type ModelTag = z.infer<typeof tagSchema>;
export const tagRefSchema = modelRefSchema.extend({ tagId: z.uuid() });
export type TagRef = z.infer<typeof tagRefSchema>;
export const createTagSchema = modelRefSchema.extend({
  tagName: tagNameSchema,
});
export type CreateTag = z.infer<typeof createTagSchema>;
export const renameTagSchema = tagRefSchema.extend({ tagName: tagNameSchema });
export type RenameTag = z.infer<typeof renameTagSchema>;
export const splitSchema = modelRefSchema.extend({
  digest: imageDigestSchema,
  split: z.enum(IMAGE_SPLITS),
});
export type SampleSplit = z.infer<typeof splitSchema>;
export const sampleSelectionSchema = modelRefSchema.extend({
  digests: z.array(imageDigestSchema).min(1),
});
export const samplesSplitSchema = sampleSelectionSchema.extend({
  split: splitSchema.shape.split,
});
export type SamplesSplit = z.infer<typeof samplesSplitSchema>;
/** Whether an experiment's photographs join its model's samples by themselves, once confirmed. */
export const sampleSourceSchema = modelRefSchema.extend({
  experiment: observationRefSchema.shape.experiment,
  enabled: z.boolean(),
});
export type SampleSource = z.infer<typeof sampleSourceSchema>;
export const sampleSourceStateSchema = z.strictObject({
  experiment: observationRefSchema.shape.experiment,
  name: z.string(),
  archived: z.boolean(),
  enabled: z.boolean(),
});
export type SampleSourceState = z.infer<typeof sampleSourceStateSchema>;
export const tagSelectionSchema = sampleSelectionSchema.extend({
  tagId: z.uuid(),
});
export type TagSelection = z.infer<typeof tagSelectionSchema>;
const observationPhotographsSchema = z.union([
  z.array(observationImageRefSchema).min(1),
  observationRefSchema,
]);
export type ObservationPhotographs = z.infer<
  typeof observationPhotographsSchema
>;
export const addSamplesSchema = modelRefSchema.extend({
  images: z.union([
    z
      .array(
        z.strictObject({
          digest: imageDigestSchema,
          filename: z.string().min(1),
        }),
      )
      .min(1),
    observationPhotographsSchema,
    z.strictObject({ experiment: observationRefSchema.shape.experiment }),
  ]),
  tagIds: z.array(z.uuid()).optional(),
  /** Creates this tag and assigns it along with `tagIds`. */
  tagName: tagNameSchema.optional(),
});
export type AddSamples = z.infer<typeof addSamplesSchema>;
