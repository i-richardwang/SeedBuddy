import type { AnnotationProgress } from "../annotation-runs/schema";
import type { AnnotationRef } from "./schema";

export interface PendingAnnotationOverview {
  ref: AnnotationRef;
  filename: string;
  progress: AnnotationProgress | null;
}

export interface PendingAnnotationsDetail {
  total: number;
  images: PendingAnnotationOverview[];
}

/**
 * Number of clear items `adoptClear` can accept on one queued image.
 * A pending scan is atomic: empty scans count as 1 when clear, while any check blocks the whole scan.
 */
export function clearAdoptableCount(image: {
  state: "reviewed" | "draft" | "detected" | "unread";
  hasPendingScan: boolean;
  pendingAiCount: number;
  needsCheck: number;
}): number {
  if (image.hasPendingScan) {
    return image.needsCheck === 0 && image.state !== "reviewed" ? 1 : 0;
  }
  return Math.max(0, image.pendingAiCount - image.needsCheck);
}
