import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import sharp from "sharp";

import { projectScan } from "../../domain/annotation/changesets";
import type { AnnotationRef } from "../../domain/annotation/schema";
import {
  AnnotationRunConflictError,
  AnnotationRunNotFoundError,
} from "../../domain/annotation-runs/errors";
import { collectRegions } from "../../domain/annotation-runs/results";
import { storeAnnotation } from "../annotations/documents";
import { adoptClearImageSuggestions } from "../annotations/image-decisions";
import {
  changesetDetail,
  changesetSummaries,
  decideImageSuggestions,
  rejectImageScan,
  revertChangeset,
} from "../annotations/public";
import { storeImage } from "../images/public";
import { database } from "../infra/db/client";
import {
  annotationPreviews,
  annotationRuns,
  annotationTasks,
} from "../infra/db/schema";
import { createModel, setModelSettings } from "../models/public";
import { readAnnotationReading, readReadings } from "../readings/public";
import { observeImages } from "../testing/experiments";
import { analyzedWithDish, storeTexts } from "../testing/images";
import { readAnnotation } from "../testing/records";
import { readTask } from "./access";
import {
  cancelAnnotationRun,
  createAnnotationRun,
  expireStaleAnnotationRuns,
} from "./runs";
import { nextAnnotationTask, savePreview, submitProposal } from "./tasks";
import {
  previewAnnotationTask,
  readAnnotationContext,
  viewAnnotationTask,
} from "./views";

async function resultOf(id: string) {
  const db = await database();
  const [run] = await db
    .select()
    .from(annotationRuns)
    .where(eq(annotationRuns.id, id));
  const rows = await db
    .select()
    .from(annotationTasks)
    .where(eq(annotationTasks.runId, id))
    .orderBy(annotationTasks.taskId);
  return collectRegions(
    run!.definition,
    rows.map((row) => ({ ...row, response: row.response! })),
  );
}

async function setup(name: string) {
  const observed = await observeImages(name, [name]);
  const ref = {
    digest: observed.digests[0]!,
    modelId: observed.version.modelId,
  };
  const run = await createAnnotationRun({ ref, input: null, scope: null });
  return { run, ref };
}
const proposal = {
  instances: [
    { id: "s1", class: "ungerminated", box_2d: [100, 100, 300, 300] },
  ],
};

async function acceptPendingBatch(ref: AnnotationRef, changesetId: string) {
  const reading = await readAnnotationReading(ref);
  const rows = reading.pendingAi.filter(
    (row) => row.changesetId === changesetId,
  );
  const ids = rows.map(({ id }) => id);
  if (rows.some((row) => row.fullScan)) {
    const instances = projectScan(
      reading.review ?? [],
      rows.map(({ delta }) => delta),
      "human",
    );
    expect(instances).not.toBeNull();
    await storeAnnotation(ref, instances!, reading.revisionId, "reviewer", {
      kind: "confirmScan",
      changesetId,
      opIds: ids,
    });
    return;
  }
  await decideImageSuggestions(ref, "reviewer", {
    scope: "bulk",
    kind: "apply",
    ids,
    expectedRevisionId: reading.revisionId,
  });
}

test("image-to-preview-to-submit is durable, idempotent and remains an unreviewed proposal", async () => {
  const { run, ref } = await setup("remote-flow");
  const next = await nextAnnotationTask(ref);
  expect(await nextAnnotationTask(ref)).toEqual(next);
  const taskId = next.taskId;
  const access = await readTask(taskId);
  const context = await readAnnotationContext(taskId);
  expect(context.filter((item) => item.kind === "image")).toHaveLength(1);
  expect(context[0]).toMatchObject({
    kind: "description",
    value: {
      contextId: run.id,
      classes: access.run.definition.config.classes,
      instructions: access.run.definition.config.instructions,
    },
  });
  const content = await viewAnnotationTask(taskId);
  expect(content[0]).toMatchObject({
    kind: "description",
    value: {
      contextId: run.id,
      core: access.task.region.core,
      patch: access.task.region.patch,
    },
  });
  const pictures = content.filter((i) => i.kind === "image");
  expect(pictures).toHaveLength(1);
  const dimensions = await sharp(pictures[0]!.bytes).metadata();
  expect(dimensions.width).toBe(
    access.task.region.patch.width * access.run.definition.config.displayScale,
  );
  expect((await nextAnnotationTask(ref)).completed).toBe(0);
  const preview = await previewAnnotationTask(taskId, proposal);
  expect(preview.panels.filter((i) => i.kind === "image")).toHaveLength(2);
  const repeated = await previewAnnotationTask(taskId, proposal);
  expect(repeated.proposalId).toBe(preview.proposalId);
  expect(repeated.panels.filter((i) => i.kind === "image")[1]!.bytes).toBe(
    preview.panels.filter((i) => i.kind === "image")[1]!.bytes,
  );
  const replies = await Promise.all([
    submitProposal(taskId, preview.proposalId),
    submitProposal(taskId, preview.proposalId),
  ]);
  expect(replies[0]).toEqual(replies[1]);
  expect(replies[0]?.status).toBe("succeeded");
  await expect(nextAnnotationTask(ref)).rejects.toThrow(
    "No AI annotation run is in progress",
  );
  expect(await readAnnotation(ref)).toBeNull();
  const [stored] = await (
    await database()
  )
    .select()
    .from(annotationRuns)
    .where(eq(annotationRuns.id, run.id));
  expect(stored!.changesetId).toBe(run.id);
  expect(
    await (
      await database()
    ).$count(annotationPreviews, eq(annotationPreviews.runId, run.id)),
  ).toBe(0);
  expect((await resultOf(run.id)).document.instances[0]!.bbox.x).toBe(
    access.run.definition.image.width * 0.1,
  );
  const batch = await changesetDetail(run.id, await database());
  expect(batch.images).toMatchObject([
    { fullScan: true, baseRevisionId: null },
  ]);
  expect(batch.ops).toMatchObject([{ op: { type: "add" }, status: "pending" }]);
  expect(
    (await readReadings(ref, await database()))?.pendingScan?.initial,
  ).toBe(true);
  await acceptPendingBatch(ref, run.id);
  expect(await readAnnotationReading(ref)).toMatchObject({ complete: true });
  await revertChangeset(run.id, "reviewer");
  expect(await readAnnotationReading(ref)).toMatchObject({
    complete: false,
    review: [],
  });
  await expect(submitProposal(taskId, "f".repeat(64))).rejects.toThrow(
    "different proposal",
  );
});

test("classes, finite geometry, preview identity and task identity are enforced", async () => {
  const { ref } = await setup("remote-validation");
  const taskId = (await nextAnnotationTask(ref)).taskId;
  await expect(
    savePreview(taskId, {
      instances: [{ ...proposal.instances[0], class: "weed" }],
    }),
  ).rejects.toThrow("Unknown annotation class");
  await expect(
    savePreview(taskId, {
      instances: [{ ...proposal.instances[0], box_2d: [100, 100, 1001, 300] }],
    }),
  ).rejects.toThrow();
  await expect(
    savePreview(taskId, {
      instances: [proposal.instances[0], proposal.instances[0]],
    }),
  ).rejects.toThrow("Duplicate");
  await expect(submitProposal(taskId, "a".repeat(64))).rejects.toThrow(
    "preview first",
  );
  await expect(readTask(`${taskId}-unknown`)).rejects.toBeInstanceOf(
    AnnotationRunNotFoundError,
  );
  await cancelAnnotationRun(ref);
  await expect(readTask(taskId)).rejects.toBeInstanceOf(
    AnnotationRunConflictError,
  );
});

test("twenty regions reuse frozen context across views and reconnects before finalization", async () => {
  const { ref } = await setup("remote-multiregion");
  await cancelAnnotationRun(ref);
  const source = await sharp({
    create: { width: 320, height: 16, channels: 3, background: "#aaa" },
  })
    .png()
    .toBuffer();
  ref.digest = (await storeImage(source)).digest;
  const model = await createModel({
    id: crypto.randomUUID(),
    name: "Regional annotation test",
    classes: ["ungerminated", "germinated"],
  });
  ref.modelId = model.id;
  await setModelSettings({
    model: ref.modelId,
    numeratorClasses: model.numeratorClasses,
    denominatorClasses: model.denominatorClasses,
    area: "image",
    annotation: {
      instructions: "Box all seeds",
      coreSize: 16,
      halo: 4,
      displayScale: 1,
    },
  });
  const second = await createAnnotationRun({ ref, input: null, scope: null });
  expect(second.progress.total).toBe(20);
  const firstTask = (await nextAnnotationTask(ref)).taskId;
  const context = await readAnnotationContext(firstTask);
  await setModelSettings({
    model: ref.modelId,
    numeratorClasses: model.numeratorClasses,
    denominatorClasses: model.denominatorClasses,
    area: "image",
    annotation: {
      instructions: "Changed future rules",
      coreSize: 32,
      halo: 4,
      displayScale: 1,
    },
  });
  let completed = 0;
  let deliveredImages = context.filter((item) => item.kind === "image").length;
  for (let status = "running"; status === "running";) {
    const next = await nextAnnotationTask(ref);
    const view = await viewAnnotationTask(next.taskId);
    expect(view.filter((item) => item.kind === "image")).toHaveLength(1);
    expect(view[0]).toMatchObject({
      kind: "description",
      value: { contextId: second.id },
    });
    expect(
      JSON.stringify(view.filter((item) => item.kind === "description")),
    ).not.toContain("Box all seeds");
    const preview = await previewAnnotationTask(next.taskId, {
      instances: [],
    });
    deliveredImages +=
      view.filter((item) => item.kind === "image").length +
      preview.panels.filter((item) => item.kind === "image").length;
    const receipt = await submitProposal(next.taskId, preview.proposalId);
    completed++;
    status = receipt.status;
    expect(receipt.status).toBe(
      completed === second.progress.total ? "succeeded" : "running",
    );
  }
  expect(completed).toBe(second.progress.total);
  expect(deliveredImages).toBe(61);
  expect(await readAnnotationContext(firstTask)).toEqual(context);
  const later = await createAnnotationRun({ ref, input: null, scope: null });
  const laterTask = (await nextAnnotationTask(ref)).taskId;
  expect(later.id).not.toBe(second.id);
  expect((await readAnnotationContext(laterTask))[0]).toMatchObject({
    kind: "description",
    value: { contextId: later.id, instructions: "Changed future rules" },
  });
  await cancelAnnotationRun(ref);
});

test("a run scoped to part of the image redraws only the regions it touches and keeps the boxes of the reading it begins from elsewhere", async () => {
  const { ref } = await setup("remote-partial");
  await cancelAnnotationRun(ref);
  const model = await createModel({
    id: crypto.randomUUID(),
    name: "Partial annotation test",
    classes: ["ungerminated", "germinated"],
  });
  ref.modelId = model.id;
  await setModelSettings({
    model: ref.modelId,
    numeratorClasses: model.numeratorClasses,
    denominatorClasses: model.denominatorClasses,
    area: "image",
    annotation: {
      instructions: "Box all seeds",
      coreSize: 16,
      halo: 4,
      displayScale: 1,
    },
  });
  const kept = {
    id: "kept",
    class: "ungerminated",
    bbox: { x: 2, y: 2, width: 4, height: 4 },
  };
  const stale = {
    id: "stale",
    class: "ungerminated",
    bbox: { x: 50, y: 50, width: 4, height: 4 },
  };
  await storeAnnotation(ref, [kept, stale], null);
  const corner = { x: 48, y: 48, width: 16, height: 16 };
  await expect(
    createAnnotationRun({ ref, input: null, scope: [corner] }),
  ).rejects.toThrow("needs the boxes to keep");
  await expect(
    createAnnotationRun({ ref, input: "pending", scope: [corner] }),
  ).rejects.toThrow("no pending to begin from");
  await expect(
    createAnnotationRun({
      ref,
      input: "review",
      scope: [{ ...corner, width: 32 }],
    }),
  ).rejects.toThrow("exceeds image bounds");
  const partial = await createAnnotationRun({
    ref,
    input: "review",
    scope: [corner],
  });
  expect(partial.progress.total).toBe(1);
  const [stored] = await (
    await database()
  )
    .select()
    .from(annotationRuns)
    .where(eq(annotationRuns.id, partial.id));
  expect(stored!.definition.input).toEqual([kept, stale]);
  const next = await nextAnnotationTask(ref);
  expect(next.taskId).toBe(`${partial.id}/tile-003-003`);
  const preview = await savePreview(next.taskId, {
    instances: [
      { id: "fresh", class: "ungerminated", box_2d: [500, 500, 700, 700] },
    ],
  });
  const receipt = await submitProposal(next.taskId, preview.proposalId);
  expect(receipt.status).toBe("succeeded");
  const done = await resultOf(partial.id);
  expect(done.document.instances.map((instance) => instance.id).sort()).toEqual(
    [`${partial.id}/tile-003-003/fresh`, "kept"],
  );
  expect(receipt.changesetId).toBe(partial.id);
  const reading = await readAnnotationReading(ref);
  expect(reading.pendingAi.map((row) => row.changesetId)).toContain(partial.id);
  const batch = await changesetDetail(partial.id, await database());
  expect(batch.images[0]).toMatchObject({
    fullScan: false,
    baseRevisionId: reading.revisionId,
  });
  expect(
    batch.ops.every((row) => !row.delta.before.some((b) => b.id === kept.id)),
  ).toBe(true);
  expect((await readAnnotation(ref))!.instances).toEqual([kept, stale]);
  await acceptPendingBatch(ref, partial.id);
  const fresh = done.document.instances.find((box) => box.id !== kept.id)!;
  expect((await readAnnotation(ref))!.instances).toEqual([
    kept,
    {
      ...fresh,
      id: batch.ops.some((row) => row.op.type === "update")
        ? stale.id
        : fresh.id,
    },
  ]);
});

test("a dish sweep can remove only canonical boxes in scanned cores", async () => {
  const model = await createModel({
    id: crypto.randomUUID(),
    name: "Dish sweep",
    classes: ["ungerminated"],
    area: "dish",
    annotation: {
      instructions: "Box all seeds",
      coreSize: 16,
      halo: 4,
      displayScale: 1,
    },
  });
  const [digest] = await storeTexts(["dish-sweep-corners"]);
  const ref = { modelId: model.id, digest: digest! };
  await analyzedWithDish(ref.digest, { x: 32, y: 32, radius: 19 });
  const db = await database();
  async function sweep(input: "review" | null) {
    const run = await createAnnotationRun({ ref, input, scope: null });
    expect(run.progress.total).toBe(12);
    for (let i = 0; i < run.progress.total; i++) {
      const { taskId } = await nextAnnotationTask(ref);
      const preview = await savePreview(taskId, { instances: [] });
      await submitProposal(taskId, preview.proposalId);
    }
    return changesetDetail(run.id, db);
  }
  await sweep(null);
  const corner = {
    id: "corner",
    class: "ungerminated",
    bbox: { x: 2, y: 2, width: 4, height: 4 },
  };
  const center = {
    ...corner,
    id: "center",
    bbox: { ...corner.bbox, x: 30, y: 30 },
  };
  await storeAnnotation(ref, [corner, center], null);
  const batch = await sweep("review");
  expect(batch.ops).toMatchObject([
    { op: { type: "remove" }, delta: { before: [center] } },
  ]);
  expect((await readAnnotation(ref))?.instances).toEqual([corner, center]);
  await acceptPendingBatch(ref, batch.proposal.id);
  expect((await readAnnotation(ref))?.instances).toEqual([corner]);
});

test("partial redraw keeps untouched boxes awaiting confirmation, replaces redrawn ones and reads seam objects once", async () => {
  const { ref } = await setup("remote-partial-notes");
  await cancelAnnotationRun(ref);
  const model = await createModel({
    id: crypto.randomUUID(),
    name: "Partial proposal notes",
    classes: ["ungerminated", "germinated"],
  });
  ref.modelId = model.id;
  await setModelSettings({
    model: ref.modelId,
    numeratorClasses: model.numeratorClasses,
    denominatorClasses: model.denominatorClasses,
    area: "image",
    annotation: {
      instructions: "Box all seeds",
      coreSize: 16,
      halo: 4,
      displayScale: 1,
    },
  });
  const base = await createAnnotationRun({ ref, input: null, scope: null });
  for (let i = 0; i < base.progress.total; i++) {
    const { taskId } = await nextAnnotationTask(ref);
    const first = taskId.endsWith("tile-000-000");
    const neighbor = taskId.endsWith("tile-000-001");
    const corner = taskId.endsWith("tile-003-003");
    const topRight = taskId.endsWith("tile-000-003");
    const box_2d = first
      ? [100, 600, 300, 950]
      : neighbor
        ? [100, 90, 300, 360]
        : [500, 500, 700, 700];
    const preview = await savePreview(taskId, {
      instances:
        first || neighbor || corner || topRight
          ? [
              {
                id: "seed",
                class: "ungerminated",
                box_2d,
                uncertain: first || corner,
              },
            ]
          : [],
    });
    await submitProposal(taskId, preview.proposalId);
  }
  const db = await database();
  const before = await resultOf(base.id);
  expect(before.uncertainIds).toHaveLength(2);
  expect(before.document.instances).toHaveLength(3);
  const corner = before.document.instances.find((box) =>
    box.id.includes("tile-003-003"),
  )!;
  const edited = {
    ...before.document.instances.find((box) =>
      box.id.includes("tile-000-003"),
    )!,
    class: "germinated",
  };
  const added = {
    ...edited,
    id: "human",
    bbox: { x: 2, y: 24, width: 4, height: 4 },
  };
  await storeAnnotation(ref, [edited, added, corner], null);
  const remainingChecks = before.uncertainIds.filter((id) => id !== corner.id);

  const partial = await createAnnotationRun({
    ref,
    input: "pending",
    scope: [{ x: 48, y: 48, width: 16, height: 16 }],
  });
  const [frozen] = await db
    .select()
    .from(annotationRuns)
    .where(eq(annotationRuns.id, partial.id));
  expect(frozen!.definition.inputUncertainIds).toEqual(remainingChecks);
  const { taskId } = await nextAnnotationTask(ref);
  const preview = await savePreview(taskId, { instances: [] });
  await submitProposal(taskId, preview.proposalId);
  const after = await resultOf(partial.id);
  expect(after.document.instances).toHaveLength(3);
  expect(after.document.instances).toContainEqual(edited);
  expect(after.document.instances).toContainEqual(added);
  expect(after.document.instances).not.toContainEqual(corner);
  expect(after.uncertainIds).toEqual(remainingChecks);
  const batch = await changesetDetail(partial.id, db);
  expect(batch.ops.map((row) => row.op)).toEqual([
    { type: "remove", boxId: corner.id },
  ]);
  await rejectImageScan(
    ref,
    base.id,
    (await readAnnotationReading(ref)).revisionId,
    "reviewer",
  );
  await acceptPendingBatch(ref, partial.id);
  expect((await readAnnotation(ref))?.instances).toEqual([edited, added]);

  const redraw = await createAnnotationRun({
    ref,
    input: "review",
    scope: null,
  });
  for (let i = 0; i < redraw.progress.total; i++) {
    const next = await nextAnnotationTask(ref);
    const empty = await savePreview(next.taskId, { instances: [] });
    await submitProposal(next.taskId, empty.proposalId);
  }
  const final = await resultOf(redraw.id);
  expect(final.document.instances).toEqual([]);
  expect(final.uncertainIds).toEqual([]);
});

test("a sweep retains its recorded empty base revision when the image is edited during the run", async () => {
  const observed = await observeImages("empty-base-sweep", [
    "empty-base-sweep",
  ]);
  const ref = {
    modelId: observed.version.modelId,
    digest: observed.digests[0]!,
  };
  await storeAnnotation(ref, [], null);
  const { revisionId } = await readAnnotationReading(ref);
  expect(revisionId).not.toBeNull();
  const run = await createAnnotationRun({ ref, input: "review", scope: null });
  const later = {
    id: "later",
    class: "ungerminated",
    bbox: { x: 45, y: 45, width: 3, height: 3 },
  };
  await storeAnnotation(ref, [later], revisionId);
  const { taskId } = await nextAnnotationTask(ref);
  const preview = await savePreview(taskId, proposal);
  await submitProposal(taskId, preview.proposalId);
  const detail = await changesetDetail(run.id, await database());
  expect(detail.images[0]?.baseRevisionId).toBe(revisionId);
  expect((await readReadings(ref, await database()))?.pendingAi).toMatchObject([
    { changesetId: run.id, fullScan: true },
  ]);
  expect(
    (await readReadings(ref, await database()))?.pendingScan?.instances,
  ).toEqual([later, ...detail.ops[0]!.delta.after]);
  await acceptPendingBatch(ref, run.id);
  expect((await readReadings(ref, await database()))?.pendingAi).toEqual([]);
  expect((await readAnnotationReading(ref)).review).toEqual([
    later,
    ...detail.ops[0]!.delta.after,
  ]);
});

test("automatic adoption leaves a conflicted full refit and its current draft intact", async () => {
  const observed = await observeImages("refit-concurrent", [
    "refit-concurrent",
  ]);
  const ref = {
    modelId: observed.version.modelId,
    digest: observed.digests[0]!,
  };
  const old = {
    id: "original",
    class: "ungerminated",
    bbox: { x: 52, y: 52, width: 5, height: 5 },
  };
  await storeAnnotation(ref, [old], null);
  const { revisionId } = await readAnnotationReading(ref);
  const run = await createAnnotationRun({ ref, input: "review", scope: null });
  const changed = { ...old, bbox: { ...old.bbox, x: 51 } };
  const added = { ...old, id: "human", bbox: { ...old.bbox, x: 34 } };
  await storeAnnotation(ref, [changed, added], revisionId);
  const { taskId } = await nextAnnotationTask(ref);
  const preview = await savePreview(taskId, proposal);
  expect((await submitProposal(taskId, preview.proposalId)).changesetId).toBe(
    run.id,
  );
  await adoptClearImageSuggestions(ref, "reviewer");
  const detail = await changesetDetail(run.id, await database());
  expect(detail.images[0]?.baseRevisionId).toBe(revisionId);
  expect(detail.ops.find((row) => row.op.type === "remove")).toMatchObject({
    status: "pending",
    conflict: "source-changed",
  });
  expect(
    (await readReadings(ref, await database()))?.pendingScan?.instances,
  ).toBeNull();
  const addition = detail.ops.find((row) => row.op.type === "add")!;
  expect(addition.status).toBe("pending");
  expect((await readAnnotation(ref))!.instances).toEqual([changed, added]);
});

test("confirming a scanned image as a whole settles what its scan still proposes", async () => {
  const { run, ref } = await setup("settle-scan");
  const { taskId } = await nextAnnotationTask(ref);
  const preview = await savePreview(taskId, proposal);
  await submitProposal(taskId, preview.proposalId);
  const db = await database();
  const summary = async () =>
    (await changesetSummaries(ref.modelId, db)).find((b) => b.id === run.id);
  expect(await summary()).toMatchObject({
    images: 1,
    kind: "initial",
    ops: 1,
    pending: 1,
    pendingCheck: 0,
    unconfirmedScans: 1,
    waitingImages: 1,
    valImages: 0,
  });
  expect((await summary())?.filename).toBeString();
  const { pendingAi } = await readAnnotationReading(ref);
  const boxes = pendingAi.flatMap((row) => row.delta.after);
  await storeAnnotation(ref, boxes.slice(0, 0), null, "reviewer");
  expect((await summary())?.pending).toBe(1);
  await storeAnnotation(
    ref,
    boxes,
    (await readAnnotationReading(ref)).revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect((await changesetDetail(run.id, db)).ops).toMatchObject([
    { status: "rejected", conflict: "superseded", decidedBy: "reviewer" },
  ]);
  expect(await summary()).toMatchObject({ pending: 0, rejected: 1 });
  await revertChangeset(run.id, "reviewer");
  expect(await readAnnotationReading(ref)).toMatchObject({
    complete: true,
    review: boxes,
  });
});

test("an empty scan stays pending until explicit whole-image confirmation", async () => {
  const { run, ref } = await setup("empty-scan-edited");
  const { taskId } = await nextAnnotationTask(ref);
  const preview = await savePreview(taskId, { instances: [] });
  await submitProposal(taskId, preview.proposalId);
  const db = await database();
  const summary = async () =>
    (await changesetSummaries(ref.modelId, db)).find((b) => b.id === run.id);
  expect(await summary()).toMatchObject({
    ops: 0,
    unconfirmedScans: 1,
    waitingImages: 1,
  });
  await storeAnnotation(ref, [], null, "reviewer");
  expect(await summary()).toMatchObject({
    unconfirmedScans: 1,
    waitingImages: 1,
  });
  await storeAnnotation(
    ref,
    [],
    (await readAnnotationReading(ref)).revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(await summary()).toMatchObject({
    unconfirmedScans: 0,
    waitingImages: 0,
  });
});

test("concurrent claims prefer distinct regions, reuse the oldest hint, and expire after five minutes", async () => {
  const [digest] = await storeTexts(["lease-tasks"]);
  const model = await createModel({
    id: crypto.randomUUID(),
    name: "Concurrent claims",
    classes: ["seed"],
    area: "image",
    annotation: {
      instructions: "Box seeds",
      coreSize: 32,
      halo: 4,
      displayScale: 1,
    },
  });
  const ref = { modelId: model.id, digest: digest! };
  const run = await createAnnotationRun({ ref, input: null, scope: null });
  const start = Date.now();
  const claim = (offset: number) =>
    nextAnnotationTask(ref, new Date(start + offset));
  const [a, b] = await Promise.all([claim(0), claim(0)]);
  expect(a.taskId).not.toBe(b.taskId);
  expect(run.progress.total).toBe(4);
  const c = await claim(10),
    d = await claim(20);
  expect(new Set([a, b, c, d].map((task) => task.taskId)).size).toBe(4);
  const first = [a.taskId, b.taskId].sort()[0]!;
  expect((await claim(30)).taskId).toBe(first);
  // The oldest claim is now on the second task. Once all hints expire,
  // the first task is again selected in stable task order.
  expect((await claim(5 * 60_000 + 31)).taskId).toBe(first);
  await cancelAnnotationRun(ref);
});

test("idle cleanup cancels only stale runs and discards their saved previews", async () => {
  const stale = await setup("stale-annotation"),
    active = await setup("active-annotation");
  const { taskId } = await nextAnnotationTask(stale.ref);
  await savePreview(taskId, { instances: [] });
  const now = new Date();
  const db = await database();
  await db
    .update(annotationRuns)
    .set({ updatedAt: new Date(now.getTime() - 2 * 60 * 60_000) })
    .where(eq(annotationRuns.id, stale.run.id));
  expect(
    await expireStaleAnnotationRuns(undefined, now),
  ).toBeGreaterThanOrEqual(1);
  expect(
    await db.$count(
      annotationPreviews,
      eq(annotationPreviews.runId, stale.run.id),
    ),
  ).toBe(0);
  await expect(nextAnnotationTask(stale.ref)).rejects.toThrow(
    "No AI annotation run",
  );
  expect((await nextAnnotationTask(active.ref)).total).toBe(
    active.run.progress.total,
  );
  await cancelAnnotationRun(active.ref);
});
