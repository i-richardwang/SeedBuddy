import { and, eq } from "drizzle-orm";

import type { AnnotationRef } from "../../domain/annotation/schema";
import {
  AnnotationRunConflictError,
  AnnotationRunNotFoundError,
} from "../../domain/annotation-runs/errors";
import { database, type Executor } from "../infra/db/client";
import { annotationRuns, annotationTasks } from "../infra/db/schema";

export const inProgress = (ref: AnnotationRef) =>
  and(
    eq(annotationRuns.imageId, ref.digest),
    eq(annotationRuns.modelId, ref.modelId),
    eq(annotationRuns.status, "running"),
  );

async function findTask(taskId: string, db: Executor, lock: boolean) {
  const query = db
    .select({ run: annotationRuns, task: annotationTasks })
    .from(annotationTasks)
    .innerJoin(annotationRuns, eq(annotationRuns.id, annotationTasks.runId))
    .where(eq(annotationTasks.taskId, taskId));
  const [found] = await (lock ? query.for("update") : query);
  if (!found) throw new AnnotationRunNotFoundError("Annotation task not found");
  if (found.run.status === "cancelled")
    throw new AnnotationRunConflictError("Annotation run is not active");
  return found;
}

/** Allows completed runs so retried submissions remain idempotent; rejects cancelled runs. */
export async function readTask(taskId: string) {
  return findTask(taskId, await database(), false);
}

/** Locks both the task and run rows for the current transaction. */
export async function lockAnnotationTask(taskId: string, db: Executor) {
  return findTask(taskId, db, true);
}
