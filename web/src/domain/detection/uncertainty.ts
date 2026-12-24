import { z } from "zod";

/** A box scored below this is as likely wrong as right. */
export const LOW_CONFIDENCE_SCORE = 0.5;

/** How sure a version was of the boxes it found in one image, whatever their class. */
export const detectionUncertaintySchema = z.strictObject({
  boxes: z.int().min(1),
  lowConfidenceCount: z.int().min(0),
  minScore: z.number().min(0).max(1),
});

export type DetectionUncertainty = z.infer<typeof detectionUncertaintySchema>;

// Versions report boxes down to their own threshold, often below 0.5, so a few low scores are ordinary.
const DOUBTFUL_SHARE = 0.1;

/** Enough low scores that checking the boxes could change the count noticeably. */
export function isDoubtful({
  boxes,
  lowConfidenceCount,
}: DetectionUncertainty): boolean {
  return lowConfidenceCount > 0 && lowConfidenceCount >= boxes * DOUBTFUL_SHARE;
}
