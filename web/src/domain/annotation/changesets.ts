import { z } from "zod";

import { canonicalJson } from "../../lib/json/canonical";
import {
  imageRectangleSchema,
  intersectionOverMinArea,
  intersectionOverUnion,
} from "../images/geometry";
import { classNameSchema } from "../models/classes";
import { AnnotationConflictError } from "./errors";
import {
  type AnnotationInstance as Box,
  annotationInstanceSchema as box,
} from "./schema";

const id = box.shape.id;
export const pointSchema = z.strictObject({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
});
const note = {
  uncertain: z.boolean().optional(),
  reason: z.string().trim().min(1).max(500).optional(),
};
export const semanticOpSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("add"), box, ...note }),
  z
    .strictObject({
      type: z.literal("update"),
      boxId: id,
      class: classNameSchema.optional(),
      bbox: imageRectangleSchema.optional(),
      ...note,
    })
    .refine((o) => !!(o.class || o.bbox), "Supply a class or bbox"),
  z.strictObject({ type: z.literal("remove"), boxId: id, ...note }),
  z
    .strictObject({
      type: z.literal("merge"),
      sourceBoxIds: z.array(id).min(2).max(100),
      kept: box,
      ...note,
    })
    .refine(
      (o) =>
        new Set(o.sourceBoxIds).size === o.sourceBoxIds.length &&
        o.sourceBoxIds.includes(o.kept.id),
      "Keep one of the distinct sources",
    ),
  z
    .strictObject({
      type: z.literal("split"),
      sourceBoxId: id,
      boxes: z.array(box).min(2).max(100),
      ...note,
    })
    .refine(
      (o) => new Set(o.boxes.map((b) => b.id)).size === o.boxes.length,
      "Split boxes need distinct IDs",
    ),
  z
    .strictObject({
      type: z.literal("flag"),
      boxId: id.optional(),
      point: pointSchema.optional(),
      roi: imageRectangleSchema.optional(),
      ...note,
    })
    .refine(
      (o) => [o.boxId, o.point, o.roi].filter(Boolean).length === 1,
      "Supply one anchor",
    ),
]);
export type SemanticOp = z.infer<typeof semanticOpSchema>;
/** A scan is judged as a whole image; a patch is judged operation by operation. */
export const proposalKinds = ["scan", "patch"] as const;
export type ProposalKind = (typeof proposalKinds)[number];

export const scanStatuses = [
  "pending",
  "confirmed",
  "rejected",
  "superseded",
  "reverted",
] as const;

export const operationStatuses = [
  "pending",
  "applied",
  "rejected",
  "reverted",
] as const;
export interface BoxDelta {
  before: Box[];
  after: Box[];
}
export function locationFlag(op: SemanticOp) {
  return op.type === "flag" && !op.boxId;
}
export function flagRegion(op: SemanticOp) {
  if (op.type !== "flag") return undefined;
  return op.roi ?? (op.point && { ...op.point, width: 0, height: 0 });
}
export function sources(op: SemanticOp): string[] {
  switch (op.type) {
    case "merge":
      return op.sourceBoxIds;
    case "split":
      return [op.sourceBoxId];
    default:
      return "boxId" in op && op.boxId ? [op.boxId] : [];
  }
}
export function reclassifyOperation(
  op: SemanticOp,
  className: string,
): SemanticOp {
  switch (op.type) {
    case "add":
      return { ...op, box: { ...op.box, class: className } };
    case "merge":
      return { ...op, kept: { ...op.kept, class: className } };
    case "update":
      return { ...op, class: className };
    case "flag":
      if (op.boxId)
        return { type: "update", boxId: op.boxId, class: className };
  }
  throw new AnnotationConflictError(
    "Only a single resulting box can be reclassified",
  );
}
export function deltaFor(op: SemanticOp, base: Box[]): BoxDelta {
  const before = sources(op).map((id) => {
    const found = base.find((b) => b.id === id);
    if (!found) throw new AnnotationConflictError(`Missing source box: ${id}`);
    return found;
  });
  switch (op.type) {
    case "add":
      return { before, after: [op.box] };
    case "update":
      return {
        before,
        after: [
          {
            ...before[0]!,
            class: op.class ?? before[0]!.class,
            bbox: op.bbox ?? before[0]!.bbox,
          },
        ],
      };
    case "merge":
      return { before, after: [op.kept] };
    case "split":
      return { before, after: op.boxes };
    case "remove":
      return { before, after: [] };
    case "flag":
      return { before, after: before };
  }
}
const SAME_SITE_IOU = 0.5;
const PLAUSIBLE_IOU = 0.2;
const PLAUSIBLE_IO_MIN = 0.5;
function overlapsSite(a: Box, b: Box) {
  return intersectionOverUnion(a.bbox, b.bbox) >= SAME_SITE_IOU;
}
function overlapMetrics(a: Box, b: Box) {
  const iou = intersectionOverUnion(a.bbox, b.bbox);
  const ioMin = intersectionOverMinArea(a.bbox, b.bbox);
  return {
    iou,
    ioMin,
    plausible: iou >= PLAUSIBLE_IOU || ioMin >= PLAUSIBLE_IO_MIN,
  };
}
export function mayBeSameObject(a: Box, b: Box) {
  return overlapMetrics(a, b).plausible;
}
export function conflictsWithPending(
  delta: BoxDelta,
  pending: { op: SemanticOp; delta: BoxDelta },
) {
  const boxes = [...pending.delta.before, ...pending.delta.after];
  const region = flagRegion(pending.op);
  return [...delta.before, ...delta.after].some(
    (box) =>
      boxes.some(
        (other) => box.id === other.id || mayBeSameObject(box, other),
      ) ||
      (!!region &&
        box.bbox.x <= region.x + region.width &&
        box.bbox.x + box.bbox.width >= region.x &&
        box.bbox.y <= region.y + region.height &&
        box.bbox.y + box.bbox.height >= region.y),
  );
}
/** Why a pending operation cannot apply as it stands. */
export type Conflict =
  | "pending-overlap"
  | "class-unavailable"
  | "source-changed"
  | "id-occupied"
  | "site-occupied";

export function applyDelta(
  current: Box[],
  delta: BoxDelta,
  mode: "protected" | "human" = "protected",
):
  | { instances: Box[] }
  | {
      conflict: Extract<
        Conflict,
        "source-changed" | "id-occupied" | "site-occupied"
      >;
    } {
  const replaced = new Map(delta.before.map((b) => [b.id, b]));
  for (const b of delta.before) {
    const actual = current.find((x) => x.id === b.id);
    if (!actual || canonicalJson(actual) !== canonicalJson(b))
      return { conflict: "source-changed" };
  }
  const rest = current.filter((b) => !replaced.has(b.id));
  const placed: Box[] = [];
  for (const b of delta.after) {
    if (rest.some((x) => x.id === b.id) || placed.some((x) => x.id === b.id))
      return { conflict: "id-occupied" };
    if (mode === "protected") {
      const prior = replaced.get(b.id);
      const moved =
        !prior || canonicalJson(prior.bbox) !== canonicalJson(b.bbox);
      if (
        placed.some((x) => overlapsSite(x, b)) ||
        (moved && rest.some((x) => overlapsSite(x, b)))
      )
        return { conflict: "site-occupied" };
    }
    placed.push(b);
  }
  return { instances: [...rest, ...placed] };
}
export function diffBoxes(before: Box[], after: Box[]): SemanticOp[] {
  const old = new Map(before.map((b) => [b.id, b])),
    next = new Set(after.map((b) => b.id));
  const changes: SemanticOp[] = before
    .filter((b) => !next.has(b.id))
    .map((b) => ({ type: "remove", boxId: b.id }));
  for (const b of after) {
    const prev = old.get(b.id);
    if (!prev) changes.push({ type: "add", box: b });
    else if (canonicalJson(prev) !== canonicalJson(b))
      changes.push({
        type: "update",
        boxId: b.id,
        ...(prev.class === b.class ? {} : { class: b.class }),
        ...(canonicalJson(prev.bbox) === canonicalJson(b.bbox)
          ? {}
          : { bbox: b.bbox }),
      });
  }
  return changes;
}
// Preserve canonical IDs across redraws: reserve exact IDs before matching remaining sites by overlap.
export function diffSweep(
  base: Box[],
  next: Box[],
  uncertainIds: readonly string[],
): SemanticOp[] {
  const remaining = new Map(base.map((box) => [box.id, box]));
  const matched = new Map<string, Box>();
  const uncertain = new Set(uncertainIds);
  for (const box of next) {
    const exact = remaining.get(box.id);
    if (exact) {
      matched.set(box.id, exact);
      remaining.delete(exact.id);
    }
  }
  const candidates: { box: Box; previous: Box; iou: number; ioMin: number }[] =
    [];
  for (const box of next) {
    if (matched.has(box.id)) continue;
    for (const previous of remaining.values()) {
      const { iou, ioMin, plausible } = overlapMetrics(previous, box);
      if (plausible) candidates.push({ box, previous, iou, ioMin });
    }
  }
  // Descending IoU reserves high-confidence sites before ambiguous replacements.
  for (const { box, previous, iou } of candidates.sort(
    (a, b) =>
      b.iou - a.iou ||
      b.ioMin - a.ioMin ||
      a.previous.id.localeCompare(b.previous.id) ||
      a.box.id.localeCompare(b.box.id),
  )) {
    if (matched.has(box.id) || !remaining.delete(previous.id)) continue;
    matched.set(box.id, previous);
    if (iou < SAME_SITE_IOU) uncertain.add(box.id);
  }
  const ops: SemanticOp[] = [];
  const additions: SemanticOp[] = [];
  for (const box of next) {
    const previous = matched.get(box.id);
    const note = uncertain.has(box.id) ? { uncertain: true } : {};
    if (!previous) {
      additions.push({ type: "add", box, ...note });
      continue;
    }
    const classChanged = previous.class !== box.class;
    const bboxChanged =
      canonicalJson(previous.bbox) !== canonicalJson(box.bbox);
    if (classChanged || bboxChanged)
      ops.push({
        type: "update",
        boxId: previous.id,
        ...(classChanged ? { class: box.class } : {}),
        ...(bboxChanged ? { bbox: box.bbox } : {}),
        ...note,
      });
    else if (note.uncertain)
      ops.push({
        type: "flag",
        boxId: previous.id,
        reason: "Uncertain sweep reading",
      });
  }
  return [
    ...ops,
    ...additions,
    ...Array.from(remaining.keys(), (boxId) => ({
      type: "remove" as const,
      boxId,
    })),
  ];
}

export const inspectionTargetSchema = z
  .strictObject({
    roi: imageRectangleSchema.optional(),
    points: z.array(pointSchema).min(1).max(64).optional(),
    boxIds: z.array(id).min(1).max(64).optional(),
  })
  .refine(
    (t) => [t.roi, t.points, t.boxIds].filter(Boolean).length === 1,
    "Select one ROI, a set of points or box IDs",
  );
export type InspectionTarget = z.infer<typeof inspectionTargetSchema>;

export interface ProposalProgress {
  id: string;
  createdAt: string;
  pending: number;
  unconfirmedScans: number;
  applied: number;
  rejected: number;
  reverted: number;
}

export type ProposalState = "pending" | "partial" | "done";

export function proposalState(proposal: ProposalProgress): ProposalState {
  const waiting = proposal.pending + proposal.unconfirmedScans;
  if (waiting === 0) return "done";
  return proposal.applied + proposal.rejected + proposal.reverted > 0
    ? "partial"
    : "pending";
}

const newestFirst = (a: ProposalProgress, b: ProposalProgress) =>
  Date.parse(b.createdAt) - Date.parse(a.createdAt);

export function sortProposals<T extends ProposalProgress>(
  proposals: readonly T[],
): T[] {
  const rank = (proposal: T) => (proposalState(proposal) === "done" ? 1 : 0);
  return [...proposals].sort((a, b) => rank(a) - rank(b) || newestFirst(a, b));
}

/** Project operations recorded against the same observed image. */
export function projectScan(
  base: Box[],
  deltas: readonly BoxDelta[],
  mode: "protected" | "human",
) {
  let instances = base;
  for (const delta of deltas) {
    const result = applyDelta(instances, delta, mode);
    if ("conflict" in result) return null;
    instances = result.instances;
  }
  return instances;
}
