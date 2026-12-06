import { z } from "zod";

import { modelAreaSchema } from "./area";

export const inferenceSettingsSchema = z.strictObject({
  confidence: z.number().finite().min(0).max(1),
  /** Long-edge target resolution in pixels. */
  imageSize: z.number().int().positive(),
  /** Square tile size in pixels; omitted for whole-frame inference. */
  tileSize: z.number().int().positive().optional(),
  /** Per-frame detection cap (applied per tile when `tileSize` is set). */
  maxDetections: z.number().int().positive(),
  endToEnd: z.boolean(),
  /** Class-agnostic NMS across overlapping predictions on the same seed. */
  agnosticNms: z.boolean().optional(),
  area: modelAreaSchema,
});
