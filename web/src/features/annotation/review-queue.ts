import type { SemanticOp } from "../../domain/annotation/changesets";
import type { getModelDetail } from "../../functions/models";
import { m } from "../../paraglide/messages";

export type ModelReviewData = Extract<
  NonNullable<Awaited<ReturnType<typeof getModelDetail>>>,
  { tab: "review" }
>;
export type ReviewTaskSummary = ModelReviewData["tasks"][number];
export type ReviewTaskView = NonNullable<ModelReviewData["task"]>;
export function reviewTaskKindLabel(
  task: Pick<ReviewTaskSummary, "kind">,
): string {
  switch (task.kind) {
    case "initial":
      return m.batch_kind_initial();
    case "redraw":
      return m.batch_kind_redraw();
    case "calibration":
      return m.batch_kind_calibration();
  }
}

export function reviewTaskTitle(task: ReviewTaskSummary): string {
  if (task.title) return task.title;
  const kind = reviewTaskKindLabel(task);
  return task.images === 1 && task.filename
    ? m.batch_untitled_file({ kind, file: task.filename })
    : m.batch_untitled_images({ kind, count: task.images });
}

export function changeLabel(row: { op: SemanticOp }): string {
  const { op } = row;
  switch (op.type) {
    case "add":
      return m.batch_add();
    case "update":
      return op.class && !op.bbox
        ? m.batch_update_class()
        : op.bbox && !op.class
          ? m.batch_update_bbox()
          : m.batch_update();
    case "remove":
      return m.batch_remove();
    case "merge":
      return m.batch_merge();
    case "split":
      return m.batch_split();
    case "flag":
      return m.batch_flag();
  }
}

export function conflictLabel(conflict: string): string {
  switch (conflict) {
    case "pending-overlap":
      return m.batch_conflict_overlap();
    case "later-edit":
    case "source-changed":
      return m.batch_conflict_later();
    case "class-unavailable":
      return m.batch_conflict_class();
    case "site-occupied":
    case "id-occupied":
      return m.batch_conflict_occupied();
    default:
      return m.batch_conflict_other();
  }
}
