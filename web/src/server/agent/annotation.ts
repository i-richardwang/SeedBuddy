import { z } from "zod";

import { inspectionTargetSchema } from "../../domain/annotation/changesets";
import {
  changesetCommands,
  changesetDetailSchema,
  changesetRefSchema,
  changesetSchema,
} from "../../domain/annotation/commands";
import { reviewSchema } from "../../domain/annotation/readings";
import {
  type AgentAnnotationRef,
  agentAnnotationRefSchema,
  annotationInstanceSchema,
} from "../../domain/annotation/schema";
import {
  annotationRunCommands,
  annotationRunRefSchema,
  annotationViewSchema,
} from "../../domain/annotation-runs/commands";
import { annotationProgressSchema } from "../../domain/annotation-runs/schema";
import { annotationTaskSchema } from "../../domain/annotation-runs/tasks";
import { resourceIdSchema } from "../../domain/identifiers/schema";
import { imageRectangleSchema } from "../../domain/images/geometry";
import { modelRefSchema } from "../../domain/models/schema";
import {
  type AnnotationPanel,
  cancelAnnotationRun,
  createAnnotationRun,
  inspectAnnotationRegion,
  nextAnnotationTask,
  previewAnnotationTask,
  readAnnotationContext,
  submitProposal,
  viewAnnotationTask,
} from "../annotation-runs/public";
import {
  appendChanges,
  cancelChangeset,
  changesetDetail,
  createChangeset,
  listChangesets,
  submitChangeset,
} from "../annotations/public";
import { snapshot } from "../infra/db/client";
import { pendingAnnotationsDetail } from "../queries/public";
import { readAnnotationReading } from "../readings/public";
import { command, Presented, query } from "./definition";

const annotationRef = ({ model, digest }: AgentAnnotationRef) => ({
  modelId: model,
  digest,
});

/** A view opens with its description, which is the answer; the images and captions after it are shown. */
function present(
  [first, ...rest]: AnnotationPanel[],
  extra?: { proposalId: string },
) {
  if (
    first?.kind !== "description" ||
    !first.value ||
    typeof first.value !== "object"
  )
    throw new Error("Missing annotation panel metadata");
  return new Presented({ ...first.value, ...extra }, rest);
}

function toChangeset({
  id,
  createdAt,
  ...batch
}: Awaited<ReturnType<typeof createChangeset>>) {
  return { changesetId: id, ...batch, createdAt: createdAt.toISOString() };
}

async function readChangeset(changesetId: string) {
  const { proposal, receipts, ...rest } = await snapshot((db) =>
    changesetDetail(changesetId, db),
  );
  return {
    ...rest,
    batch: toChangeset(proposal),
    receipts: receipts.map((r) => ({ ...r, at: r.at.toISOString() })),
  };
}

const instances = z.array(annotationInstanceSchema);

export const annotationOperations = [
  query({
    scopes: ["annotation"],
    name: "annotation-inspect",
    description:
      "Inspect a local ROI, points or canonical box IDs with native-resolution CLEAN and numbered CANONICAL overlays, current revisionId and model instructions. All returned crop/box coordinates and subsequent changeset-append operations use original image pixels { x, y, width, height }.",
    input: inspectionTargetSchema.safeExtend({ ref: agentAnnotationRefSchema }),
    output: z.looseObject({
      crop: imageRectangleSchema,
      boxes: z.array(annotationInstanceSchema.extend({ number: z.int() })),
      classes: z.array(z.string()),
      revisionId: z.uuid().nullable(),
      instructions: z.string(),
    }),
    handler: async ({ ref, ...target }) =>
      present(await inspectAnnotationRegion(annotationRef(ref), target)),
  }),
  command({
    ...changesetCommands.create,
    transaction: "service",
    description: "Open an independent multi-image calibration batch.",
    handler: async ({ model, title }, actor) =>
      toChangeset(await createChangeset(model, title, actor)),
  }),
  command({
    ...changesetCommands.append,
    transaction: "service",
    description:
      "Append original-pixel ({ x, y, width, height }) semantic operations (add, update, remove, merge, split, flag) against the observed baseRevisionId. Replaying an identical append is idempotent. Local inspection establishes partial coverage only.",
    handler: async ({ changesetId, digest, baseRevisionId, ops }, actor) => ({
      changesetId,
      opIds: await appendChanges(
        changesetId,
        digest,
        baseRevisionId,
        ops,
        actor,
      ),
    }),
  }),
  query({
    scopes: ["annotation"],
    name: "changeset-list",
    description: "List independent batches for a model.",
    input: modelRefSchema,
    output: z.strictObject({ changesets: z.array(changesetSchema) }),
    handler: async ({ model }) => ({
      changesets: (await listChangesets(model)).map(toChangeset),
    }),
  }),
  query({
    scopes: ["annotation"],
    name: "changeset-read",
    description:
      "Read a batch, per-op receipts (applied, pending, rejected, reverted, conflicts) and affected corpus/experiment memberships.",
    input: changesetRefSchema,
    output: changesetDetailSchema,
    handler: ({ changesetId }) => readChangeset(changesetId),
  }),
  command({
    ...changesetCommands.submit,
    transaction: "service",
    description:
      "Freeze a batch for human review. Submitting changes no annotation: it marks operations that overlap other pending changes or no longer fit the current boxes as conflicts for the reviewer. Returns the batch with its operations; never retry to overwrite conflicts.",
    handler: async ({ changesetId }, actor) => {
      await submitChangeset(changesetId, actor);
      return readChangeset(changesetId);
    },
  }),
  command({
    ...changesetCommands.cancel,
    transaction: "service",
    description:
      "Discard an open calibration batch and its operations. Submitted batches are frozen.",
    handler: async ({ changesetId }, actor) => {
      await cancelChangeset(changesetId, actor);
      return { changesetId, cancelled: true as const };
    },
  }),
  query({
    scopes: ["annotation"],
    name: "annotation-pending",
    description:
      "List up to 100 corpus/observation images awaiting AI annotation (active runs first to resume via annotation-next, then incomplete canonical coverage on models with instructions). Filter optionally by model.",
    input: z.strictObject({ model: resourceIdSchema.optional() }),
    output: z.strictObject({
      total: z.int(),
      images: z.array(
        z.object({
          filename: z.string(),
          ref: agentAnnotationRefSchema,
          progress: annotationProgressSchema.nullable(),
        }),
      ),
    }),
    handler: async ({ model }) => {
      const queue = await pendingAnnotationsDetail(model);
      return {
        ...queue,
        images: queue.images.map((image) => ({
          ...image,
          ref: { model: image.ref.modelId, digest: image.ref.digest },
        })),
      };
    },
  }),
  query({
    scopes: ["annotation"],
    name: "annotation-read",
    description:
      "Read current annotation layers for `(digest, model)`: canonical annotation (`revisionId`, `complete`), current model detection, per-image pending AI changes and active run progress. Only confirmed annotations and detection contribute photographic experiment readings.",
    input: annotationRunRefSchema,
    output: reviewSchema
      .pick({
        revisionId: true,
        complete: true,
        width: true,
        height: true,
        pendingAi: true,
        pendingScan: true,
        progress: true,
      })
      .extend({
        ref: agentAnnotationRefSchema,
        review: instances.nullable(),
        detection: instances.nullable(),
        reading: z.enum(["review", "detection"]).nullable(),
      }),
    handler: async ({ ref }) => ({
      ...(await readAnnotationReading(annotationRef(ref))),
      ref,
    }),
  }),
  command({
    ...annotationRunCommands.start,
    transaction: "service",
    description:
      "Start a tiled annotation run for `(digest, model)`. Optional `input` seeds boxes (explicit list or source: `review`, `pending`, `detection`); optional `scope` (source-pixel boxes, requires `input`) redraws only intersecting regions. Fails if a run is already active (resume with `annotation-next`); completing the run submits pending AI suggestions for in-place human review.",
    handler: async ({ ref, ...request }) => {
      const { progress } = await createAnnotationRun({
        ...request,
        ref: annotationRef(ref),
      });
      return { progress };
    },
  }),
  command({
    ...annotationRunCommands.next,
    transaction: "service",
    description:
      "Return the next pending region `taskId` and progress for an active run. Concurrent agents are sent to distinct regions for five minutes. When every pending region was handed out, returns the one handed out longest ago.",
    handler: ({ ref }) => nextAnnotationTask(annotationRef(ref)),
  }),
  command({
    ...annotationRunCommands.cancel,
    transaction: "service",
    description:
      "Cancel an active annotation run and discard its accepted regions.",
    handler: async ({ ref }) => {
      await cancelAnnotationRun(annotationRef(ref));
      return { cancelled: true as const };
    },
  }),
  query({
    scopes: ["annotation"],
    name: "annotation-context",
    description:
      "Load the run's shared image overview, classes and instructions. Reuse them for regions with the same contextId. Call at conversation start, when contextId changes, or after context loss.",
    input: annotationTaskSchema,
    output: z.looseObject({
      contextId: z.string(),
      classes: z.array(z.string()),
      instructions: z.string(),
    }),
    handler: async ({ taskId }) => present(await readAnnotationContext(taskId)),
  }),
  query({
    scopes: ["annotation"],
    name: "annotation-view",
    description:
      "View one region: CLEAN, optional INITIAL reference boxes, source geometry and contextId. Load annotation-context if its context is not already available. Follow that context's classes and instructions.",
    input: annotationTaskSchema,
    output: annotationViewSchema,
    handler: async ({ taskId }) => present(await viewAnnotationTask(taskId)),
  }),
  command({
    ...annotationRunCommands.preview,
    transaction: "service",
    description:
      "Preview a complete proposal with normalized box_2d edges. Returns CLEAN, PROPOSED and proposalId. Inspect the images before submitting.",
    handler: async ({ taskId, instances }) => {
      const { panels, proposalId } = await previewAnnotationTask(taskId, {
        instances,
      });
      return present(panels, { proposalId });
    },
  }),
  command({
    ...annotationRunCommands.submit,
    transaction: "service",
    description:
      "Accept exactly the previewed proposal. Idempotent for the same proposalId. Accepting the last region completes the run.",
    handler: ({ taskId, proposalId }, actor) =>
      submitProposal(taskId, proposalId, actor),
  }),
];
