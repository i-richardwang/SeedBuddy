import { and, asc, eq, isNull } from "drizzle-orm";

import type { AnnotationRef } from "../../domain/annotation/schema";
import { AnnotationRunConflictError } from "../../domain/annotation-runs/errors";
import { collectRegions } from "../../domain/annotation-runs/results";
import { prepareProposal } from "../../domain/annotation-runs/tasks";
import { recordSweep, submitChangeset } from "../annotations/public";
import { operationTime, single, transaction } from "../infra/db/client";
import {
  annotationPreviews,
  annotationRuns,
  annotationTasks,
} from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { inProgress, lockAnnotationTask } from "./access";

function conflict(message: string): never {
  throw new AnnotationRunConflictError(message);
}

const acceptance = (
  taskId: string,
  { changesetId, status, completed, total }: typeof annotationRuns.$inferSelect,
) => {
  if (status === "cancelled") return conflict("Annotation run is not active");
  return {
    taskId,
    accepted: true as const,
    ...(changesetId ? { changesetId } : {}),
    status,
    completed,
    total,
  };
};

/**
 * Where concurrent agents were last sent, kept in this process to spread them over regions. It
 * grants nothing: losing it only repeats work. The run and task row locks serialize submissions,
 * and `acceptedProposalId` makes each acceptance idempotent.
 */
const DISPATCH_HINT_MS = 5 * 60_000;
const dispatchHints = new Map<string, { runId: string; expires: number }>();

export function clearRunDispatchHints(runId: string) {
  for (const [id, hint] of dispatchHints)
    if (hint.runId === runId) dispatchHints.delete(id);
}

export async function nextAnnotationTask(
  ref: AnnotationRef,
  suppliedAt?: Date,
) {
  return transaction(async (db) => {
    const at = await operationTime(db, suppliedAt);
    const [run] = await db
      .update(annotationRuns)
      .set({ updatedAt: at })
      .where(inProgress(ref))
      .returning({
        id: annotationRuns.id,
        completed: annotationRuns.completed,
        total: annotationRuns.total,
      });
    if (!run)
      return conflict("No AI annotation run is in progress for this image");
    const pending = await db
      .select({ taskId: annotationTasks.taskId })
      .from(annotationTasks)
      .where(
        and(
          eq(annotationTasks.runId, run.id),
          isNull(annotationTasks.response),
        ),
      )
      .orderBy(asc(annotationTasks.taskId));
    const now = at.getTime();
    for (const [id, hint] of dispatchHints)
      if (hint.expires <= now) dispatchHints.delete(id);
    let next: string | undefined;
    let earliestExpiry = Infinity;
    for (const candidate of pending) {
      const hint = dispatchHints.get(candidate.taskId);
      if (!hint) {
        next = candidate.taskId;
        break;
      }
      if (hint.expires < earliestExpiry) {
        next = candidate.taskId;
        earliestExpiry = hint.expires;
      }
    }
    if (!next) return conflict("No pending region remains");
    dispatchHints.set(next, { runId: run.id, expires: now + DISPATCH_HINT_MS });
    return { taskId: next, completed: run.completed, total: run.total };
  });
}

export async function savePreview(taskId: string, value: unknown) {
  return transaction(async (db) => {
    const { run, task } = await lockAnnotationTask(taskId, db);
    if (task.response) return conflict("Region has already been accepted");
    if (run.status !== "running")
      return conflict("Annotation run is not active");
    const { response, content } = prepareProposal(
      value,
      task.region,
      run.definition,
    );
    const proposalId = documentDigest({ taskId, response });
    await db
      .insert(annotationPreviews)
      .values({ runId: run.id, taskId, proposalId, response })
      .onConflictDoNothing();
    await db
      .update(annotationRuns)
      .set({ updatedAt: await operationTime(db) })
      .where(eq(annotationRuns.id, run.id));
    return { run, task, content, proposalId };
  });
}

export async function submitProposal(
  taskId: string,
  proposalId: string,
  actor = "sweep",
) {
  const receipt = await transaction(async (db) => {
    const { run, task } = await lockAnnotationTask(taskId, db);
    const runId = run.id;
    if (task.response) {
      if (task.acceptedProposalId !== proposalId)
        return conflict("Region already accepted a different proposal");
      return acceptance(taskId, run);
    }
    if (run.status !== "running")
      return conflict("Annotation run is not active");
    const [preview] = await db
      .select()
      .from(annotationPreviews)
      .where(
        and(
          eq(annotationPreviews.runId, runId),
          eq(annotationPreviews.taskId, taskId),
          eq(annotationPreviews.proposalId, proposalId),
        ),
      );
    if (!preview)
      return conflict("Unknown proposal for this region; preview first");
    await db
      .update(annotationTasks)
      .set({ response: preview.response, acceptedProposalId: proposalId })
      .where(eq(annotationTasks.taskId, taskId));
    const completed = run.completed + 1;
    const succeeded = completed === run.total;
    const answered = succeeded
      ? (
          await db
            .select()
            .from(annotationTasks)
            .where(eq(annotationTasks.runId, runId))
            .orderBy(asc(annotationTasks.taskId))
        ).flatMap(({ response, ...task }) =>
          response ? [{ ...task, response }] : [],
        )
      : [];
    const content = succeeded ? collectRegions(run.definition, answered) : null;
    let changesetId: string | null = null;
    if (content) {
      const reviewable = await recordSweep(
        run.id,
        run.modelId,
        actor,
        run.definition,
        content,
        db,
      );
      if (reviewable) {
        await submitChangeset(run.id, actor, db);
        changesetId = run.id;
      }
      await db
        .delete(annotationPreviews)
        .where(eq(annotationPreviews.runId, runId));
    }
    const updated = single(
      await db
        .update(annotationRuns)
        .set({
          completed,
          status: succeeded ? "succeeded" : "running",
          changesetId,
          updatedAt: await operationTime(db),
        })
        .where(eq(annotationRuns.id, runId))
        .returning(),
      "annotationRuns",
    );
    return acceptance(taskId, updated);
  });
  dispatchHints.delete(taskId);
  return receipt;
}
