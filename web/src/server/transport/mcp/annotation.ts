import type { McpServer, ToolAnnotations } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  inspectionTargetSchema,
  semanticOpSchema,
} from "../../../domain/annotation/changesets";
import { annotationRunRequestSchema } from "../../../domain/annotation-runs/schema";
import {
  annotationPreviewSchema,
  annotationSubmitSchema,
  annotationTaskSchema,
} from "../../../domain/annotation-runs/tasks";
import { resourceIdSchema } from "../../../domain/identifiers/schema";
import { imageDigestSchema } from "../../../domain/images/schema";
import { classifyAgentFailure } from "../../agent/public";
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
} from "../../annotation-runs/public";
import {
  appendChanges,
  cancelChangeset,
  changesetDetail,
  createChangeset,
  listChangesets,
  submitChangeset,
} from "../../annotations/public";
import { snapshot } from "../../infra/db/client";
import { pendingAnnotationsDetail } from "../../queries/public";
import { readAnnotationReading } from "../../readings/public";
import { annotationOutputs, toolRefSchema } from "./annotation-output";
import { registerAnnotationPrompts } from "./annotation-prompts";
import { mcpErrorContent } from "./errors";

const domainRef = ({ model, digest }: z.infer<typeof toolRefSchema>) => ({
  modelId: model,
  digest,
});

const textContent = (value: unknown) => ({
  type: "text" as const,
  text: typeof value === "string" ? value : JSON.stringify(value),
});
const content = (panels: AnnotationPanel[]) =>
  panels.map((panel) =>
    panel.kind === "image"
      ? {
          type: "image" as const,
          data: panel.bytes.toString("base64"),
          mimeType: "image/png",
        }
      : textContent(panel.value),
  );

function json(value: Record<string, unknown>) {
  return { structuredContent: value, content: [textContent(value)] };
}
function withPanels(panels: AnnotationPanel[], extra?: { proposalId: string }) {
  const first = panels[0];
  if (
    first?.kind !== "description" ||
    !first.value ||
    typeof first.value !== "object"
  )
    throw new Error("Missing annotation panel metadata");
  const structuredContent = { ...first.value, ...extra };
  return {
    structuredContent,
    content: [textContent(structuredContent), ...content(panels.slice(1))],
  };
}

function toolBatch({
  id,
  createdAt,
  ...batch
}: Awaited<ReturnType<typeof createChangeset>>) {
  return { changesetId: id, ...batch, createdAt: createdAt.toISOString() };
}
async function readBatch(changesetId: string) {
  const { proposal, receipts, ...rest } = await snapshot((db) =>
    changesetDetail(changesetId, db),
  );
  return json({
    ...rest,
    batch: toolBatch(proposal),
    receipts: receipts.map((r) => ({ ...r, at: r.at.toISOString() })),
  });
}

export function registerAnnotationTools(server: McpServer, actor: string) {
  registerAnnotationPrompts(server);
  function register<S extends z.ZodObject>(
    name: keyof typeof annotationOutputs,
    description: string,
    inputSchema: S,
    annotations: ToolAnnotations,
    call: (args: z.infer<S>) => Promise<{
      structuredContent: Record<string, unknown>;
      content: (
        | ReturnType<typeof textContent>
        | { type: "image"; data: string; mimeType: string }
      )[];
    }>,
  ) {
    const schema: z.ZodType = inputSchema;
    const outputSchema: z.ZodType = annotationOutputs[name];
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        outputSchema,
        annotations: {
          destructiveHint: false,
          openWorldHint: false,
          ...annotations,
        },
      },
      async (args) => {
        try {
          // The SDK validates inputSchema before invoking call.
          return await call(args as z.infer<S>);
        } catch (error) {
          const { code, message } = classifyAgentFailure(error, name);
          return mcpErrorContent({ code, message });
        }
      },
    );
  }
  register(
    "annotation-inspect",
    "Inspect a local ROI, points or canonical box IDs with native-resolution CLEAN and numbered CANONICAL overlays, current revisionId and model instructions. All returned crop/box coordinates and subsequent changeset-append operations use original image pixels { x, y, width, height }.",
    inspectionTargetSchema.safeExtend({ ref: toolRefSchema }),
    { readOnlyHint: true },
    async ({ ref, ...target }) =>
      withPanels(await inspectAnnotationRegion(domainRef(ref), target)),
  );
  const identifier = z.strictObject({ changesetId: z.uuid() });
  register(
    "changeset-create",
    "Open an independent multi-image calibration batch.",
    z.strictObject({
      model: resourceIdSchema,
      title: z.string().trim().min(1).max(160),
    }),
    { readOnlyHint: false },
    async (a) =>
      json(toolBatch(await createChangeset(a.model, a.title, actor))),
  );
  register(
    "changeset-append",
    "Append original-pixel ({ x, y, width, height }) semantic operations (add, update, remove, merge, split, flag) against the observed baseRevisionId. Replaying an identical append is idempotent. Local inspection establishes partial coverage only.",
    identifier.extend({
      digest: imageDigestSchema,
      baseRevisionId: z.uuid().nullable(),
      ops: z.array(semanticOpSchema).min(1).max(1000),
    }),
    { readOnlyHint: false },
    async (a) =>
      json({
        changesetId: a.changesetId,
        opIds: await appendChanges(
          a.changesetId,
          a.digest,
          a.baseRevisionId,
          a.ops,
          actor,
        ),
      }),
  );
  register(
    "changeset-list",
    "List independent batches for a model.",
    z.strictObject({ model: resourceIdSchema }),
    { readOnlyHint: true },
    async (a) =>
      json({ changesets: (await listChangesets(a.model)).map(toolBatch) }),
  );
  register(
    "changeset-read",
    "Read a batch, per-op receipts (applied, pending, rejected, reverted, conflicts) and affected corpus/experiment memberships.",
    identifier,
    { readOnlyHint: true },
    async (a) => readBatch(a.changesetId),
  );
  register(
    "changeset-submit",
    "Freeze a batch for human review. Submitting changes no annotation: it marks operations that overlap other pending changes or no longer fit the current boxes as conflicts for the reviewer. Returns the batch with its operations; never retry to overwrite conflicts.",
    identifier,
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    async (a) => {
      await submitChangeset(a.changesetId, actor);
      return readBatch(a.changesetId);
    },
  );
  register(
    "changeset-cancel",
    "Discard an open calibration batch and its operations. Submitted batches are frozen.",
    identifier,
    { readOnlyHint: false, destructiveHint: true },
    async ({ changesetId }) => {
      await cancelChangeset(changesetId, actor);
      return json({ changesetId, cancelled: true });
    },
  );
  register(
    "annotation-pending",
    "List up to 100 corpus/observation images awaiting AI annotation (active runs first to resume via annotation-next, then incomplete canonical coverage on models with instructions). Filter optionally by model.",
    z.strictObject({ model: resourceIdSchema.optional() }),
    { readOnlyHint: true },
    async (args) => {
      const queue = await pendingAnnotationsDetail(args.model);
      return json({
        ...queue,
        images: queue.images.map((image) => ({
          ...image,
          ref: { model: image.ref.modelId, digest: image.ref.digest },
        })),
      });
    },
  );
  register(
    "annotation-read",
    "Read current annotation layers for `(digest, model)`: canonical annotation (`revisionId`, `complete`), current model detection, per-image pending AI changes and active run progress. Only confirmed annotations and detection contribute photographic experiment readings.",
    z.strictObject({ ref: toolRefSchema }),
    { readOnlyHint: true },
    async ({ ref }) =>
      json({ ...(await readAnnotationReading(domainRef(ref))), ref }),
  );
  register(
    "annotation-start",
    "Start a tiled annotation run for `(digest, model)`. Optional `input` seeds boxes (explicit list or source: `review`, `pending`, `detection`); optional `scope` (source-pixel boxes, requires `input`) redraws only intersecting regions. Fails if a run is already active (resume with `annotation-next`); completing the run submits pending AI suggestions for in-place human review.",
    annotationRunRequestSchema.extend({ ref: toolRefSchema }),
    { readOnlyHint: false },
    async (args) => {
      const run = await createAnnotationRun({
        ...args,
        ref: domainRef(args.ref),
      });
      return json({ progress: run.progress });
    },
  );
  register(
    "annotation-next",
    "Return the next pending region `taskId` and progress for an active run. Concurrent agents are sent to distinct regions for five minutes. When every pending region was handed out, returns the one handed out longest ago.",
    z.strictObject({ ref: toolRefSchema }),
    { readOnlyHint: false },
    async (args) => json(await nextAnnotationTask(domainRef(args.ref))),
  );
  register(
    "annotation-cancel",
    "Cancel an active annotation run and discard its accepted regions.",
    z.strictObject({ ref: toolRefSchema }),
    { readOnlyHint: false, destructiveHint: true },
    async (args) => {
      await cancelAnnotationRun(domainRef(args.ref));
      return json({ cancelled: true });
    },
  );
  register(
    "annotation-context",
    "Load the run's shared image overview, classes and instructions. Reuse them for regions with the same contextId. Call at conversation start, when contextId changes, or after context loss.",
    annotationTaskSchema,
    { readOnlyHint: true },
    async (args) => withPanels(await readAnnotationContext(args.taskId)),
  );
  register(
    "annotation-view",
    "View one region: CLEAN, optional INITIAL reference boxes, source geometry and contextId. Load annotation-context if its context is not already available. Follow that context's classes and instructions.",
    annotationTaskSchema,
    { readOnlyHint: true },
    async (args) => withPanels(await viewAnnotationTask(args.taskId)),
  );
  register(
    "annotation-preview",
    "Preview a complete proposal with normalized box_2d edges. Returns CLEAN, PROPOSED and proposalId. Inspect the images before submitting.",
    annotationPreviewSchema,
    { readOnlyHint: false },
    async (args) => {
      const { panels, proposalId } = await previewAnnotationTask(args.taskId, {
        instances: args.instances,
      });
      return withPanels(panels, { proposalId });
    },
  );
  register(
    "annotation-submit",
    "Accept exactly the previewed proposal. Idempotent for the same proposalId. Accepting the last region completes the run.",
    annotationSubmitSchema,
    { readOnlyHint: false, idempotentHint: true },
    async (args) =>
      json(await submitProposal(args.taskId, args.proposalId, actor)),
  );
}
