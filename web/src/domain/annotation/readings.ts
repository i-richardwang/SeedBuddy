import { z } from "zod";

import { canonicalJson } from "../../lib/json/canonical";
import { annotationProgressSchema } from "../annotation-runs/schema";
import { detectionResultSchema } from "../detection/schema";
import { boundingRectangle, sourcePixel } from "../images/geometry";
import { applyDelta, semanticOpSchema } from "./changesets";
import { instancesFromDetection } from "./detection";
import {
  type AnnotationInstance,
  annotationInstanceSchema,
  annotationRefSchema,
  annotationSchema,
  type ReviewSource,
} from "./schema";

const pendingSuggestionSchema = z.strictObject({
  id: z.uuid(),
  changesetId: z.uuid(),
  changesetTitle: z.string(),
  fullScan: z.boolean(),
  op: semanticOpSchema,
  delta: z.strictObject({
    before: z.array(annotationInstanceSchema),
    after: z.array(annotationInstanceSchema),
  }),
  conflict: z.string().nullable(),
  createdAt: z.string(),
});
export type PendingSuggestion = z.infer<typeof pendingSuggestionSchema>;

const imageReadingsSchema = z.strictObject({
  revisionId: z.uuid().nullable(),
  complete: z.boolean(),
  ref: annotationRefSchema,
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  detection: detectionResultSchema.nullable(),
  annotation: annotationSchema.nullable(),
  progress: annotationProgressSchema.nullable(),
  pendingAi: z.array(pendingSuggestionSchema),
  pendingScan: z
    .strictObject({
      changesetId: z.uuid(),
      initial: z.boolean(),
      instances: z.array(annotationInstanceSchema).nullable(),
    })
    .nullable(),
});

export type ImageReadings = z.infer<typeof imageReadingsSchema>;

export const reviewSchema = imageReadingsSchema.extend({
  filename: z.string(),
  /** The image belongs to the model's validation split. */
  validation: z.boolean(),
});
export type Review = z.infer<typeof reviewSchema>;

export function sourceInstances(
  readings: ImageReadings,
  source: ReviewSource,
): AnnotationInstance[] | null {
  if (source === "review") return readings.annotation?.instances ?? null;
  return readings.detection ? instancesFromDetection(readings.detection) : null;
}

/** The part of the image a pending change concerns. */
export function suggestionRegion({
  op,
  delta,
}: Pick<PendingSuggestion, "op" | "delta">) {
  const boxes = [...delta.before, ...delta.after].map((box) => box.bbox);
  if (op.type === "flag") {
    if (op.roi) boxes.push(op.roi);
    if (op.point) boxes.push(sourcePixel(op.point));
  }
  return boundingRectangle(boxes);
}

/** What the scan asks its reviewer to look at, while the canvas still shows it as proposed. */
export function scanChecks(
  { pendingAi, pendingScan }: ImageReadings,
  instances: readonly AnnotationInstance[],
) {
  const drawn = new Map(instances.map((box) => [box.id, canonicalJson(box)]));
  return pendingAi.flatMap(({ id, changesetId, op, delta }) => {
    if (changesetId !== pendingScan?.changesetId) return [];
    if (!op.uncertain && op.type !== "flag") return [];
    if (
      delta.after.length &&
      !delta.after.some((box) => drawn.get(box.id) === canonicalJson(box))
    )
      return [];
    const bbox = suggestionRegion({ op, delta });
    return bbox ? [{ id, bbox, reason: op.reason }] : [];
  });
}

/** Project pending changes for draft seeding. A full scan replaces older scans. */
export function suggestedDraft(readings: ImageReadings) {
  const { pendingAi, pendingScan } = readings;
  if (!pendingAi.length && !pendingScan) return null;
  const rows = pendingAi.filter(
    (row) => !row.fullScan || row.changesetId === pendingScan?.changesetId,
  );
  let instances = readings.annotation?.instances ?? [];
  const uncertain = new Set<string>();
  for (const { op, delta } of rows) {
    const applied = applyDelta(instances, delta, "human");
    if ("conflict" in applied) continue;
    instances = applied.instances;
    if (op.uncertain || op.type === "flag")
      for (const box of delta.after) uncertain.add(box.id);
  }
  return {
    instances,
    uncertainIds: instances
      .filter((box) => uncertain.has(box.id))
      .map((box) => box.id),
  };
}

export function annotationReading(readings: ImageReadings) {
  const review = sourceInstances(readings, "review");
  const detection = sourceInstances(readings, "detection");
  return {
    ref: readings.ref,
    revisionId: readings.revisionId,
    complete: readings.complete,
    width: readings.width,
    height: readings.height,
    reading: readings.complete
      ? ("review" as const)
      : detection
        ? ("detection" as const)
        : null,
    review,
    detection,
    pendingAi: readings.pendingAi,
    pendingScan: readings.pendingScan,
    progress: readings.progress,
  };
}
