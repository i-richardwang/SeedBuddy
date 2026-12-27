import { randomUUID } from "node:crypto";

import { and, eq, inArray, lte } from "drizzle-orm";

import {
  type ImageReadings,
  sourceInstances,
  suggestedDraft,
} from "../../domain/annotation/readings";
import {
  type AnnotationRef,
  annotationSchema,
} from "../../domain/annotation/schema";
import { AnnotationRunConflictError } from "../../domain/annotation-runs/errors";
import {
  type AnnotationProgress,
  annotationDefinitionSchema,
  type StartAnnotationRun,
} from "../../domain/annotation-runs/schema";
import { regions } from "../../domain/annotation-runs/tasks";
import { ValidationError } from "../../domain/errors";
import type { ImageRectangle } from "../../domain/images/geometry";
import { assertInstanceClasses } from "../../domain/models/classes";
import {
  ensureImageDishAnalyzed,
  lockImage,
  requireStoredImage,
  resolveDishCoverage,
} from "../images/public";
import {
  database,
  type Executor,
  operationTime,
  transaction,
} from "../infra/db/client";
import {
  annotationPreviews,
  annotationRuns,
  annotationTasks,
  models,
} from "../infra/db/schema";
import { requireModel } from "../models/public";
import { readReadings } from "../readings/public";
import { inProgress } from "./access";
import { clearRunDispatchHints } from "./tasks";

export async function createAnnotationRun(
  request: StartAnnotationRun,
): Promise<{ id: string; progress: AnnotationProgress }> {
  const [model] = await (
    await database()
  )
    .select({ area: models.area })
    .from(models)
    .where(eq(models.id, request.ref.modelId));
  if (model?.area === "dish") {
    await ensureImageDishAnalyzed(request.ref.digest);
  }
  return transaction(async (db) => {
    await lockImage(request.ref.digest, db);
    const [active] = await db
      .select()
      .from(annotationRuns)
      .where(inProgress(request.ref));
    if (active)
      throw new AnnotationRunConflictError(
        `This image already has an AI annotation run in progress (${active.completed}/${active.total} regions)`,
      );
    const { definition, fallback } = await freezeDefinition(request, db);
    const tasks = regions(definition);
    if (!tasks.length)
      throw new AnnotationRunConflictError("The scope touches no region");
    if (tasks.length > 4096)
      throw new AnnotationRunConflictError(
        "Annotation requires too many regions; increase the model's core size",
      );
    const id = randomUUID();
    const now = await operationTime(db);
    await db.insert(annotationRuns).values({
      id,
      imageId: request.ref.digest,
      modelId: request.ref.modelId,
      definition,
      status: "running",
      total: tasks.length,
      createdAt: now,
      updatedAt: now,
    });
    for (let i = 0; i < tasks.length; i += 1000) {
      await db.insert(annotationTasks).values(
        tasks.slice(i, i + 1000).map((region) => ({
          runId: id,
          taskId: `${id}/${region.id}`,
          region,
        })),
      );
    }
    if (fallback)
      console.info(
        `${JSON.stringify({
          event: "annotation-run.full-image-coverage",
          runId: id,
          imageId: request.ref.digest,
          reason: fallback,
        })}\n`,
      );
    return { id, progress: { completed: 0, total: tasks.length } };
  });
}

function readingInput(
  readings: ImageReadings | null,
  source: Extract<StartAnnotationRun["input"], string>,
) {
  const seed =
    readings &&
    (source === "pending"
      ? suggestedDraft(readings)
      : { instances: sourceInstances(readings, source), uncertainIds: [] });
  if (!seed?.instances)
    throw new AnnotationRunConflictError(
      `The image has no ${source} to begin from`,
    );
  return { input: seed.instances, inputUncertainIds: seed.uncertainIds };
}

class AnnotationInvalidError extends ValidationError {
  readonly code = "annotation_invalid";
}

async function freezeDefinition(request: StartAnnotationRun, db: Executor) {
  const image = await requireStoredImage(request.ref.digest, db);
  const model = await requireModel(request.ref.modelId, db);
  const frame = { digest: image.id, width: image.width, height: image.height };
  const readings = await readReadings(request.ref, db);
  const initial =
    typeof request.input === "string"
      ? readingInput(readings, request.input)
      : { input: request.input, inputUncertainIds: [] };
  const { input } = initial;
  if (input) {
    const parsed = annotationSchema.safeParse({
      schemaVersion: 1,
      image: frame,
      instances: input,
    });
    if (!parsed.success) {
      throw new AnnotationInvalidError(
        parsed.error.issues
          .map((issue) =>
            issue.path.length
              ? `${issue.path.join(".")}: ${issue.message}`
              : issue.message,
          )
          .join("; "),
      );
    }
    assertInstanceClasses(model.classes, input, "AI annotation input");
  }
  if (request.scope) {
    if (!input)
      throw new AnnotationRunConflictError(
        "Redrawing part of the image needs the boxes to keep; pass input",
      );
    const inside = (b: ImageRectangle) =>
      b.x >= 0 &&
      b.y >= 0 &&
      b.x + b.width <= image.width &&
      b.y + b.height <= image.height;
    if (!request.scope.every(inside))
      throw new AnnotationRunConflictError("Scope exceeds image bounds");
  }
  const { instructions, ...region } = model.annotation;
  if (!instructions)
    throw new AnnotationRunConflictError(
      "The model has no annotation instructions; add them on the Models page",
    );
  const dish = model.area === "dish" ? resolveDishCoverage(image) : null;
  const definition = annotationDefinitionSchema.parse({
    baseRevisionId: readings?.revisionId ?? null,
    image: frame,
    coverage: dish?.coverage ?? null,
    ...initial,
    scope: request.scope,
    config: {
      classes: model.classes,
      instructions,
      area: model.area,
      ...region,
    },
  });
  return { definition, fallback: dish?.fallback ?? null };
}

export async function cancelAnnotationRun(
  ref: AnnotationRef,
  runId?: string,
): Promise<void> {
  const id = await transaction(async (db) => {
    const [cancelled] = await db
      .update(annotationRuns)
      .set({ status: "cancelled", updatedAt: await operationTime(db) })
      .where(
        and(inProgress(ref), runId ? eq(annotationRuns.id, runId) : undefined),
      )
      .returning({ id: annotationRuns.id });
    if (!cancelled)
      throw new AnnotationRunConflictError(
        "No AI annotation run is in progress for this image",
      );
    await db
      .delete(annotationPreviews)
      .where(eq(annotationPreviews.runId, cancelled.id));
    return cancelled.id;
  });
  clearRunDispatchHints(id);
}

/** A cancelled run keeps nothing worth keeping its image for. */
export async function discardCancelledRuns(
  image: string,
  db: Executor,
): Promise<void> {
  await db
    .delete(annotationRuns)
    .where(
      and(
        eq(annotationRuns.imageId, image),
        eq(annotationRuns.status, "cancelled"),
      ),
    );
}

export async function expireStaleAnnotationRuns(
  maxIdleMs = 2 * 60 * 60_000,
  suppliedAt?: Date,
) {
  if (!Number.isFinite(maxIdleMs) || maxIdleMs <= 0)
    throw new Error("Idle timeout must be positive");
  const expired = await transaction(async (db) => {
    const now = await operationTime(db, suppliedAt);
    const rows = await db
      .update(annotationRuns)
      .set({ status: "cancelled", updatedAt: now })
      .where(
        and(
          eq(annotationRuns.status, "running"),
          lte(annotationRuns.updatedAt, new Date(now.getTime() - maxIdleMs)),
        ),
      )
      .returning({ id: annotationRuns.id });
    const ids = rows.map((row) => row.id);
    if (ids.length)
      await db
        .delete(annotationPreviews)
        .where(inArray(annotationPreviews.runId, ids));
    return ids;
  });
  for (const id of expired) clearRunDispatchHints(id);
  return expired.length;
}
