import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";

import type { SemanticOp } from "../../domain/annotation/changesets";
import { AnnotationConflictError } from "../../domain/annotation/errors";
import { ValidationError } from "../../domain/errors";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import {
  createAnnotationRun,
  nextAnnotationTask,
  submitProposal,
} from "../annotation-runs/public";
import { savePreview } from "../annotation-runs/tasks";
import { listSampleOverviews, setSampleSplit } from "../corpus/public";
import { database } from "../infra/db/client";
import {
  annotationRevisions,
  changesetImages,
  models,
} from "../infra/db/schema";
import { readReadings } from "../readings/public";
import { observeSamples } from "../testing/corpus";
import { singleClassVersion } from "../testing/models";
import { freezeSamples } from "../testing/training";
import {
  changesetDetail,
  changesetTask,
  pendingImageDigests,
  pendingImageQueue,
} from "./changeset-queries";
import {
  appendChanges,
  createChangeset,
  revertChangeset,
  submitChangeset,
} from "./changesets";
import { restoreAnnotationRevision, storeAnnotation } from "./documents";
import {
  adoptClearImageSuggestions,
  decideImageSuggestions,
  rejectImageScan,
} from "./image-decisions";
import { listAnnotationRevisions, readHead, revisionAt } from "./revisions";

const box = (id: string, x: number) => ({
  id,
  class: "ungerminated",
  bbox: { x, y: 3, width: 4, height: 6 },
});
async function fixture(name: string) {
  const version = await singleClassVersion(name, "v1");
  const { modelId } = version;
  const seeded = await observeSamples(
    `${name}-tag`,
    [`${name}a`, `${name}b`, `${name}c`],
    version,
  );
  const ref = { modelId, digest: seeded.digests[0]! },
    db = await database();
  async function draft(ops: SemanticOp[], digest = ref.digest) {
    const proposal = await createChangeset(modelId, name, "agent");
    const ids = await appendChanges(
      proposal.id,
      digest,
      (await readHead({ modelId, digest }, db))?.revisionId ?? null,
      ops,
      "agent",
    );
    return { ...proposal, ids, ref: { modelId, digest } };
  }
  const apply = async (
    proposal: Awaited<ReturnType<typeof draft>>,
    ids = proposal.ids,
    scope: "focused" | "bulk" = "bulk",
  ) =>
    decideImageSuggestions(proposal.ref, "reviewer", {
      scope,
      kind: "apply",
      ids,
      expectedRevisionId:
        (await readHead(proposal.ref, db))?.revisionId ?? null,
    });
  const scan = async (ops: SemanticOp[]) => {
    const proposal = await draft(ops);
    await db
      .update(changesetImages)
      .set({ kind: "scan", scanStatus: "pending" })
      .where(eq(changesetImages.changesetId, proposal.id));
    await submitChangeset(proposal.id, "agent");
    return proposal;
  };
  return { ref, db, draft, scan, apply, ...seeded };
}
test("bulk apply skips overlaps and stale or empty review scopes cannot write", async () => {
  const { ref, db, draft } = await fixture("revision-conflict");
  const original = box("source", 2);
  await storeAnnotation(ref, [original], null);
  const head = (await readHead(ref, db))!.revisionId;
  const first = await draft([
    { type: "update", boxId: original.id, class: "empty" },
    { type: "add", box: box("independent", 40) },
  ]);
  const rival = await draft([{ type: "remove", boxId: original.id }]);
  await submitChangeset(rival.id, "agent");
  await submitChangeset(first.id, "agent");
  expect((await changesetDetail(first.id, db)).ops[0]?.conflict).toBe(
    "pending-overlap",
  );
  expect((await changesetDetail(rival.id, db)).ops[0]?.conflict).toBe(
    "pending-overlap",
  );
  await expect(
    decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: [],
      expectedRevisionId: head,
    }),
  ).rejects.toBeInstanceOf(AnnotationConflictError);
  await expect(
    decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: first.ids,
      expectedRevisionId: null,
    }),
  ).rejects.toBeInstanceOf(AnnotationConflictError);
  expect(
    await decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: [...first.ids, ...rival.ids],
      expectedRevisionId: head,
    }),
  ).toMatchObject({ appliedCount: 1, skippedCount: 2, remaining: 2 });
  expect(
    await decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: rival.ids,
      expectedRevisionId: (await readHead(ref, db))!.revisionId,
    }),
  ).toMatchObject({ appliedCount: 0, skippedCount: 1 });
  await decideImageSuggestions(ref, "reviewer", {
    scope: "bulk",
    kind: "reject",
    ids: rival.ids,
    expectedRevisionId: (await readHead(ref, db))!.revisionId,
  });
  expect((await changesetDetail(first.id, db)).ops[0]).toMatchObject({
    status: "pending",
    conflict: null,
  });
});
test("submitting writes nothing; every change waits for a reviewer, whose decisions stay immutable", async () => {
  const { ref, db, draft, apply } = await fixture("revision-submit");
  const a = await draft([
    { type: "add", box: box("a", 2) },
    { type: "flag", point: { x: 1, y: 1 } },
    { type: "add", box: box("c", 50), uncertain: true },
  ]);
  const b = await draft([{ type: "add", box: box("b", 25) }]);
  await Promise.all([a, b].map((s) => submitChangeset(s.id, "agent")));
  expect(await readHead(ref, db)).toBeNull();
  for (const proposal of [a, b])
    expect(
      (await changesetDetail(proposal.id, db)).ops.map((o) => [
        o.status,
        o.conflict,
      ]),
    ).toEqual(
      proposal === a
        ? [
            ["pending", null],
            ["pending", null],
            ["pending", null],
          ]
        : [["pending", null]],
    );
  const [certain] = (await changesetDetail(a.id, db)).ops;
  await apply(a, [certain!.id]);
  const current = await readHead(ref, db);
  expect(current).toMatchObject({ complete: false });
  expect(current?.document.instances).toHaveLength(1);
  const [revision] = await db
    .select()
    .from(annotationRevisions)
    .where(eq(annotationRevisions.id, current!.revisionId!));
  expect((await listAnnotationRevisions(ref, db))[0]?.actorName).toBeNull();
  expect(revision).toMatchObject({
    actor: "reviewer",
    source: "human",
    changesetId: a.id,
  });
  await expect(
    db
      .update(annotationRevisions)
      .set({ actor: "agent" })
      .where(eq(annotationRevisions.id, revision!.id))
      .execute(),
  ).rejects.toThrow();
});
test("revert preserves later edits even after the human restores identical coordinates", async () => {
  const { ref, db, draft, apply } = await fixture("revision-undo");
  const a = box("a", 1),
    b = box("b", 35);
  await storeAnnotation(ref, [], null);
  const proposal = await draft([
    { type: "add", box: a },
    { type: "add", box: b },
  ]);
  await submitChangeset(proposal.id, "agent");
  await apply(proposal);
  const moved = [{ ...a, class: "empty" }, b];
  await storeAnnotation(ref, moved, (await readHead(ref, db))!.revisionId);
  await storeAnnotation(ref, [a, b], (await readHead(ref, db))!.revisionId);
  expect(await revertChangeset(proposal.id, "reviewer")).toEqual({
    revertedImages: 1,
    skippedImages: 0,
    revertedOps: 1,
    skippedOps: 1,
  });
  expect(
    (await listAnnotationRevisions(ref, db)).map(({ source }) => source),
  ).toEqual(["revert", "human", "human", "human", "human"]);
  expect((await readHead(ref, db))?.document.instances).toEqual([a]);
  expect(
    (await changesetDetail(proposal.id, db)).ops.map((o) => [
      o.status,
      o.conflict,
    ]),
  ).toEqual([
    ["applied", "later-edit"],
    ["reverted", null],
  ]);
});
test("training snapshots exclude pending corrections and unconfirmed drafts", async () => {
  const { ref, db, digests, tag, draft, apply } =
    await fixture("revision-trial");
  await setSampleSplit({
    model: ref.modelId,
    digest: digests[0]!,
    split: "train",
  });
  await setSampleSplit({
    model: ref.modelId,
    digest: digests[1]!,
    split: "val",
  });
  for (const digest of digests.slice(0, 2))
    await storeAnnotation(
      { ...ref, digest },
      [box("original", 2)],
      null,
      "reviewer",
      { kind: "save", complete: true },
    );
  const partial = await draft(
    [{ type: "add", box: box("partial", 1) }],
    digests[2]!,
  );
  await submitChangeset(partial.id, "agent");
  await apply(partial);
  const snapshot = () => freezeSamples(ref.modelId, [tag.id]);
  const baseline = await snapshot();
  expect(baseline.images).toHaveLength(2);
  const proposal = await createChangeset(ref.modelId, "trial", "agent");
  for (const image of baseline.images)
    await appendChanges(
      proposal.id,
      image.digest,
      (await readHead({ ...ref, digest: image.digest }, db))!.revisionId,
      [{ type: "add", box: box("extra", 49) }],
      "agent",
    );
  await submitChangeset(proposal.id, "agent");
  expect((await snapshot()).id).toBe(baseline.id);
  const trainImage = baseline.images.find((image) => image.split === "train")!;
  const target = { ...ref, digest: trainImage.digest };
  const changes = await changesetDetail(proposal.id, db);
  await decideImageSuggestions(target, "reviewer", {
    scope: "bulk",
    kind: "apply",
    ids: changes.ops
      .filter((row) => row.imageId === target.digest)
      .map(({ id }) => id),
    expectedRevisionId: (await readHead(target, db))!.revisionId,
  });
  const adopted = await snapshot();
  expect(adopted.id).not.toBe(baseline.id);
  for (const image of adopted.images)
    expect(image.annotation.instances).toHaveLength(
      image.split === "train" ? 2 : 1,
    );
});
test("explicit image decisions can reclassify an occupied site and acknowledge a location flag", async () => {
  const { ref, db, draft } = await fixture("crowded-spot");
  const neighbor = box("neighbor", 4),
    proposed = box("proposed", 5);
  await storeAnnotation(ref, [neighbor], null, "reviewer", {
    kind: "save",
    complete: true,
  });
  const proposal = await draft([
    { type: "add", box: proposed },
    { type: "flag", point: { x: 40, y: 30 } },
  ]);
  await submitChangeset(proposal.id, "agent");
  const [add, flag] = (await changesetDetail(proposal.id, db)).ops;
  expect(add).toMatchObject({ status: "pending", conflict: "site-occupied" });
  await decideImageSuggestions(ref, "reviewer", {
    scope: "focused",
    kind: "apply",
    ids: [add!.id],
    expectedRevisionId: (await readHead(ref, db))!.revisionId,
    reclassify: "empty",
  });
  await decideImageSuggestions(ref, "reviewer", {
    scope: "focused",
    kind: "apply",
    ids: [flag!.id],
    expectedRevisionId: (await readHead(ref, db))!.revisionId,
  });
  expect((await readHead(ref, db))!.document.instances).toEqual([
    neighbor,
    { ...proposed, class: "empty" },
  ]);
  expect(
    (await changesetDetail(proposal.id, db)).ops.map((row) => row.status),
  ).toEqual(["applied", "applied"]);
  await revertChangeset(proposal.id, "reviewer");
  expect((await readHead(ref, db))!.document.instances).toEqual([neighbor]);
});

test("acknowledging a box records the observed flag without making it a later box edit", async () => {
  const { ref, db, draft, apply } = await fixture("flag-acknowledgement");
  await storeAnnotation(ref, [], null);
  const added = box("seed", 3);
  const add = await draft([{ type: "add", box: added }]);
  await submitChangeset(add.id, "agent");
  await apply(add);
  const flag = {
    type: "flag",
    boxId: added.id,
    reason: "Check emergence",
  } as const;
  const note = await draft([flag]);
  await submitChangeset(note.id, "agent");
  await apply(note);
  const [row] = (await changesetDetail(note.id, db)).ops;
  const [revision] = await db
    .select()
    .from(annotationRevisions)
    .where(eq(annotationRevisions.id, row!.appliedRevisionId!));
  expect(revision).toMatchObject({
    ops: [flag],
    delta: { before: [], after: [] },
    source: "human",
    actor: "reviewer",
  });
  expect(row).toMatchObject({
    status: "applied",
    delta: { before: [added], after: [added] },
  });

  await revertChangeset(add.id, "reviewer");
  expect((await readHead(ref, db))?.document.instances).toEqual([]);
  await revertChangeset(note.id, "reviewer");
  expect((await changesetDetail(note.id, db)).ops[0]?.status).toBe("reverted");
  expect((await readHead(ref, db))?.document.instances).toEqual([]);
});

test("editing a partial annotation preserves coverage until explicit whole-image confirmation", async () => {
  const { ref, db, draft, apply } = await fixture("partial-save");
  const a = box("a", 1),
    b = box("b", 21);
  const proposal = await draft([{ type: "add", box: a }]);
  await submitChangeset(proposal.id, "agent");
  await apply(proposal);
  await storeAnnotation(ref, [a, b], (await readHead(ref, db))!.revisionId);
  expect((await readHead(ref, db))!.complete).toBe(false);
  await storeAnnotation(
    ref,
    [a, b],
    (await readHead(ref, db))!.revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  const current = (await readHead(ref, db))!;
  const [revision] = await db
    .select()
    .from(annotationRevisions)
    .where(eq(annotationRevisions.id, current.revisionId));
  expect(revision).toMatchObject({
    source: "human",
    beforeComplete: false,
    complete: true,
    ops: [],
  });
});

test("an overlapping split is marked at submission and stays pending until a human accepts it", async () => {
  const { ref, db, draft, apply } = await fixture("split-overlap");
  const a = box("source", 4);
  const sibling = { ...a, id: "sibling" };
  await storeAnnotation(ref, [a], null);
  const proposal = await draft([
    { type: "split", sourceBoxId: a.id, boxes: [a, sibling] },
  ]);
  await submitChangeset(proposal.id, "agent");
  expect((await changesetDetail(proposal.id, db)).ops[0]).toMatchObject({
    status: "pending",
    conflict: "site-occupied",
  });
  expect((await readHead(ref, db))!.document.instances).toEqual([a]);
  await apply(proposal, proposal.ids, "focused");
  expect((await readHead(ref, db))!.document.instances).toEqual([a, sibling]);
});

test("an uncertain replacement marks the removal it overlaps for review", async () => {
  const { ref, db, draft } = await fixture("interlocked-replacement");
  const old = box("old", 2);
  const replacement = box("replacement", 4);
  await storeAnnotation(ref, [old], null);
  const proposal = await draft([
    { type: "add", box: replacement, uncertain: true },
    { type: "remove", boxId: old.id },
  ]);
  await submitChangeset(proposal.id, "agent");
  expect((await changesetDetail(proposal.id, db)).ops).toMatchObject([
    { status: "pending" },
    { status: "pending", conflict: "pending-overlap" },
  ]);
  expect((await readHead(ref, db))?.document.instances).toEqual([old]);
});

test("bulk adoption leaves a move into an occupied site pending", async () => {
  const { ref, db, draft } = await fixture("moved-source");
  const source = box("source", 3),
    neighbor = box("neighbor", 20);
  await storeAnnotation(ref, [source, neighbor], null, "reviewer", {
    kind: "save",
    complete: true,
  });
  const proposal = await draft([
    { type: "update", boxId: source.id, bbox: neighbor.bbox },
  ]);
  await submitChangeset(proposal.id, "agent");
  expect((await changesetDetail(proposal.id, db)).ops[0]).toMatchObject({
    status: "pending",
    conflict: "site-occupied",
  });
  expect(await adoptClearImageSuggestions(ref, "reviewer")).toMatchObject({
    remaining: 1,
  });
  expect((await readHead(ref, db))?.document.instances).toEqual([
    source,
    neighbor,
  ]);
});

test("training includes a new human draft only after whole-image confirmation", async () => {
  const { ref, tag, digests, db } = await fixture("training-coverage");
  // The two confirmed images need both sides between them.
  for (const [index, split] of [
    [1, "train"],
    [2, "val"],
  ] as const)
    await setSampleSplit({
      model: ref.modelId,
      digest: digests[index]!,
      split,
    });
  for (const digest of digests.slice(1))
    await storeAnnotation({ ...ref, digest }, [], null, "reviewer", {
      kind: "save",
      complete: true,
    });
  const eligible = async () =>
    (await freezeSamples(ref.modelId, [tag.id])).images.map(
      (image) => image.digest,
    );
  const instances = [box("first", 3)];
  await storeAnnotation(ref, instances, null);
  expect(await eligible()).not.toContain(ref.digest);
  await storeAnnotation(
    ref,
    instances,
    (await readHead(ref, db))!.revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(await eligible()).toContain(ref.digest);
  await storeAnnotation(
    ref,
    [{ ...instances[0]!, class: "germinated" }],
    (await readHead(ref, db))!.revisionId,
  );
  expect(await eligible()).toContain(ref.digest);
});

test("new sweeps supersede older scans and edited confirmation commits once without granting proposal ownership", async () => {
  const { ref, db } = await fixture("unified-superseding");
  await db
    .update(models)
    .set({
      annotation: {
        ...DEFAULT_MODEL_ANNOTATION,
        instructions: "Box the seeds.",
      },
    })
    .where(eq(models.id, ref.modelId));
  const sweep = async (instances: typeof proposalBoxes) => {
    const run = await createAnnotationRun({ ref, input: null, scope: null });
    for (let i = 0; i < run.progress.total; i++) {
      const { taskId } = await nextAnnotationTask(ref);
      const preview = await savePreview(taskId, { instances });
      await submitProposal(taskId, preview.proposalId);
    }
    return run.id;
  };
  const proposalBoxes = [
    { id: "one", class: "ungerminated", box_2d: [100, 100, 200, 200] },
  ];
  const empty = await sweep([]);
  const first = await sweep(proposalBoxes);
  const second = await sweep(proposalBoxes);
  expect((await changesetDetail(empty, db)).images[0]?.scanStatus).toBe(
    "superseded",
  );
  expect((await changesetDetail(first, db)).ops[0]).toMatchObject({
    status: "rejected",
    conflict: "superseded",
  });
  const [scan] = (await changesetDetail(second, db)).ops;
  const drawn = scan!.delta.after[0]!;
  const tweaked = { ...drawn, class: "germinated" };
  await storeAnnotation(ref, [tweaked], null, "reviewer", {
    kind: "confirmScan",
    changesetId: second,
    opIds: [scan!.id],
  });
  expect(await readHead(ref, db)).toMatchObject({
    complete: true,
    document: { instances: [tweaked] },
  });
  const details = await changesetDetail(second, db);
  const history = await listAnnotationRevisions(ref, db);
  expect(history).toMatchObject([
    { source: "human", complete: true, changesetId: null, addedCount: 1 },
  ]);
  expect(details.images[0]).toMatchObject({
    scanStatus: "confirmed",
    confirmedRevisionId: null,
  });
  expect(details.ops[0]).toMatchObject({
    status: "applied",
    appliedRevisionId: history[0]!.id,
    appliedDelta: { before: [], after: [tweaked] },
  });
  expect(await revertChangeset(second, "reviewer")).toEqual({
    revertedImages: 0,
    skippedImages: 1,
    revertedOps: 0,
    skippedOps: 0,
  });
  expect(await listAnnotationRevisions(ref, db)).toEqual(history);
  expect(await readHead(ref, db)).toMatchObject({
    complete: true,
    document: { instances: [tweaked] },
  });
});

test("per-image decisions span proposals and direct edits settle only the affected suggestions", async () => {
  const { ref, db, draft, digests } = await fixture("unified-image-decisions");
  const a = box("a", 3),
    b = box("b", 20),
    c = box("c", 40);
  await storeAnnotation(ref, [a, b, c], null, "reviewer");
  const initialDraft = (await readHead(ref, db))!.revisionId;
  const first = await draft([
    { type: "merge", sourceBoxIds: [a.id, b.id], kept: a },
  ]);
  const second = await draft([{ type: "remove", boxId: c.id }]);
  const other = await draft([{ type: "add", box: a }], digests[1]);
  await submitChangeset(first.id, "agent");
  await submitChangeset(second.id, "agent");
  await submitChangeset(other.id, "agent");

  const queue = await pendingImageQueue(ref.modelId, db);
  expect(queue).toHaveLength(2);
  expect(await pendingImageDigests(ref.modelId, db)).toEqual(
    queue.map(({ digest }) => digest),
  );
  expect(queue.find(({ digest }) => digest === ref.digest)).toMatchObject({
    state: "draft",
    pendingAiCount: 2,
  });
  const saved = await storeAnnotation(
    ref,
    [a, { ...b, class: "empty" }, c],
    (await readHead(ref, db))!.revisionId,
    "reviewer",
    { kind: "save", complete: true },
  );
  expect(saved).toEqual({
    status: "saved",
    revisionId: (await readHead(ref, db))!.revisionId,
    remaining: 1,
    hasPendingScan: false,
  });
  expect((await changesetDetail(first.id, db)).ops[0]).toMatchObject({
    status: "rejected",
    conflict: "superseded",
  });
  expect((await changesetDetail(second.id, db)).ops[0]?.status).toBe("pending");

  const added = await draft([
    { type: "add", box: box("replacement", 48), uncertain: true },
  ]);
  await submitChangeset(added.id, "agent");
  expect(
    await decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: [...second.ids, ...added.ids],
      expectedRevisionId: (await readHead(ref, db))!.revisionId,
    }),
  ).toMatchObject({ remaining: 0 });
  expect((await changesetDetail(second.id, db)).ops[0]?.status).toBe("applied");
  expect((await changesetDetail(added.id, db)).ops[0]?.status).toBe("applied");
  expect((await changesetDetail(other.id, db)).ops[0]?.status).toBe("pending");

  const edited = (await readHead(ref, db))!;
  const history = await listAnnotationRevisions(ref, db);
  expect(history).toHaveLength(3);
  for (const proposal of [second, added])
    expect(
      (await changesetDetail(proposal.id, db)).ops[0]?.appliedRevisionId,
    ).toBe(edited.revisionId);
  expect(history[0]!.changesetId).toBeNull();
  await restoreAnnotationRevision(
    ref,
    initialDraft,
    edited.revisionId,
    "reviewer",
  );
  expect(await readHead(ref, db)).toMatchObject({
    complete: false,
    document: { instances: [a, b, c] },
  });
});

test("rejecting an empty full scan removes it from the queue and leaves any annotation untouched", async () => {
  const { ref, db } = await fixture("unified-empty");
  await db
    .update(models)
    .set({
      annotation: {
        ...DEFAULT_MODEL_ANNOTATION,
        instructions: "Box the seeds.",
      },
    })
    .where(eq(models.id, ref.modelId));
  const run = await createAnnotationRun({ ref, input: null, scope: null });
  for (let i = 0; i < run.progress.total; i++) {
    const { taskId } = await nextAnnotationTask(ref);
    const preview = await savePreview(taskId, { instances: [] });
    await submitProposal(taskId, preview.proposalId);
  }
  expect(await pendingImageQueue(ref.modelId, db)).toMatchObject([
    {
      digest: ref.digest,
      pendingAiCount: 0,
      hasPendingScan: true,
      hasPendingAi: true,
    },
  ]);
  expect(await rejectImageScan(ref, run.id, null, "reviewer")).toMatchObject({
    remaining: 0,
  });
  expect(await readHead(ref, db)).toBeNull();
  expect(await pendingImageQueue(ref.modelId, db)).toEqual([]);
  expect((await changesetDetail(run.id, db)).images[0]?.scanStatus).toBe(
    "rejected",
  );
});

test.each(["as-is", "edited", "later-edit"] as const)(
  "an 80-box scan commits once and reverts only while intact (%s)",
  async (scenario) => {
    const { ref, db, scan } = await fixture(`scan-commit-${scenario}`);
    const before = [box("prior-draft", 56)];
    await storeAnnotation(ref, before, null);
    const head = (await readHead(ref, db))!;
    const instances = Array.from({ length: 80 }, (_, i) => ({
      id: `scan-${i}`,
      class: "ungerminated",
      bbox: { x: (i % 10) * 5, y: Math.floor(i / 10) * 5, width: 2, height: 2 },
    }));
    const proposal = await scan([
      { type: "remove", boxId: before[0]!.id },
      ...instances.map((box) => ({ type: "add" as const, box })),
    ]);
    if (scenario === "edited")
      instances[0] = { ...instances[0]!, class: "empty" };
    const confirm = (base: string | null, opIds: string[]) =>
      storeAnnotation(ref, instances, base, "reviewer", {
        kind: "confirmScan",
        changesetId: proposal.id,
        opIds,
      });
    await expect(confirm(null, proposal.ids)).rejects.toBeInstanceOf(
      AnnotationConflictError,
    );
    await expect(
      confirm(head.revisionId, proposal.ids.slice(1)),
    ).rejects.toBeInstanceOf(AnnotationConflictError);
    await confirm(head.revisionId, proposal.ids);
    const history = await listAnnotationRevisions(ref, db);
    expect(history).toHaveLength(2);
    expect(history[0]).toMatchObject({
      source: "human",
      complete: true,
      addedCount: 80,
      removedCount: 1,
      changesetId: scenario === "edited" ? null : proposal.id,
    });
    expect(await revisionAt(ref, history[0]!.id, db)).toEqual({
      complete: true,
      instances,
    });
    const confirmed = await changesetDetail(proposal.id, db);
    expect(confirmed.images[0]).toMatchObject({
      scanStatus: "confirmed",
      confirmedRevisionId: scenario === "edited" ? null : history[0]!.id,
    });
    expect(
      confirmed.ops.every(
        (row) =>
          row.status === "applied" &&
          row.appliedRevisionId === history[0]!.id &&
          row.appliedDelta !== null,
      ),
    ).toBe(true);
    if (scenario === "later-edit")
      await storeAnnotation(
        ref,
        instances,
        (await readHead(ref, db))!.revisionId,
      );
    const priorToUndo = await readHead(ref, db);
    const outcome = await revertChangeset(proposal.id, "reviewer");
    if (scenario !== "as-is") {
      expect(outcome).toEqual({
        revertedImages: 0,
        skippedImages: 1,
        revertedOps: 0,
        skippedOps: 0,
      });
      expect(await readHead(ref, db)).toEqual(priorToUndo);
      return;
    }
    expect(outcome).toEqual({
      revertedImages: 1,
      skippedImages: 0,
      revertedOps: 81,
      skippedOps: 0,
    });
    expect(await readHead(ref, db)).toMatchObject({
      complete: false,
      document: { instances: before },
    });
    expect(await listAnnotationRevisions(ref, db)).toMatchObject([
      { source: "revert", complete: false, changesetId: proposal.id },
      ...history,
    ]);
    const reverted = await changesetDetail(proposal.id, db);
    expect(reverted.images[0]?.scanStatus).toBe("reverted");
    expect(reverted.ops.every((row) => row.status === "reverted")).toBe(true);
  },
);

test("scan rejection leaves competing patches alone and the last patch rejection leaves a draft incomplete", async () => {
  const { ref, db, draft, scan } = await fixture("scoped-scan-rejection");
  const existing = box("draft", 45);
  await storeAnnotation(ref, [existing], null);
  const current = (await readHead(ref, db))!;
  const patch = await draft([{ type: "add", box: box("patch", 2) }]);
  await submitChangeset(patch.id, "agent");
  const proposal = await scan([{ type: "add", box: box("scan", 2) }]);
  expect((await changesetDetail(patch.id, db)).ops[0]?.conflict).toBe(
    "pending-overlap",
  );
  await expect(
    rejectImageScan(ref, proposal.id, null, "reviewer"),
  ).rejects.toBeInstanceOf(AnnotationConflictError);
  await expect(
    rejectImageScan(ref, patch.id, current.revisionId, "reviewer"),
  ).rejects.toBeInstanceOf(AnnotationConflictError);
  expect(
    await rejectImageScan(ref, proposal.id, current.revisionId, "reviewer"),
  ).toMatchObject({
    remaining: 1,
    pendingIds: patch.ids,
    hasPendingScan: false,
  });
  expect((await changesetDetail(proposal.id, db)).images[0]?.scanStatus).toBe(
    "rejected",
  );
  expect((await changesetDetail(patch.id, db)).ops[0]).toMatchObject({
    status: "pending",
    conflict: null,
  });
  expect(
    await decideImageSuggestions(ref, "reviewer", {
      scope: "bulk",
      kind: "reject",
      ids: patch.ids,
      expectedRevisionId: current.revisionId,
    }),
  ).toMatchObject({ remaining: 0 });
  expect(await readHead(ref, db)).toEqual(current);
});

test("restoring a revision checks the observed head and refreshes stale source conflicts", async () => {
  const { ref, db, draft } = await fixture("restore-conflicts");
  const old = box("seed", 2);
  await storeAnnotation(ref, [old], null);
  const first = (await readHead(ref, db))!;
  const moved = { ...old, bbox: { ...old.bbox, x: 20 } };
  await storeAnnotation(ref, [moved], (await readHead(ref, db))!.revisionId);
  const latest = (await readHead(ref, db))!;
  const proposal = await draft([{ type: "remove", boxId: old.id }]);
  await submitChangeset(proposal.id, "agent");
  await expect(
    restoreAnnotationRevision(
      ref,
      first.revisionId,
      first.revisionId,
      "reviewer",
    ),
  ).rejects.toBeInstanceOf(AnnotationConflictError);
  expect((await changesetDetail(proposal.id, db)).ops[0]?.conflict).toBeNull();
  const restored = await restoreAnnotationRevision(
    ref,
    first.revisionId,
    latest.revisionId,
    "reviewer",
  );
  expect((await changesetDetail(proposal.id, db)).ops[0]?.conflict).toBe(
    "source-changed",
  );
  expect(await readHead(ref, db)).toMatchObject({
    revisionId: restored,
    complete: false,
    document: { instances: [old] },
  });
  await restoreAnnotationRevision(ref, latest.revisionId, restored, "reviewer");
  expect((await changesetDetail(proposal.id, db)).ops[0]?.conflict).toBeNull();
});

test("drawing a new box settles nearby adds and flags and clears remaining overlap", async () => {
  const { ref, db, draft } = await fixture("manual-resolves-site");
  const proposal = await draft([
    { type: "add", box: box("suggested", 2) },
    { type: "flag", point: { x: 4, y: 6 } },
    { type: "flag", roi: { x: 1, y: 2, width: 36, height: 8 } },
    { type: "add", box: box("farther", 30) },
  ]);
  await submitChangeset(proposal.id, "agent");
  expect((await changesetDetail(proposal.id, db)).ops[3]?.conflict).toBe(
    "pending-overlap",
  );
  await storeAnnotation(ref, [box("drawn", 3)], null, "reviewer");
  const { ops } = await changesetDetail(proposal.id, db);
  for (const row of ops.slice(0, 3))
    expect(row).toMatchObject({
      status: "rejected",
      conflict: "superseded",
      decidedBy: "reviewer",
    });
  expect(ops[3]).toMatchObject({ status: "pending", conflict: null });
});

test.each([
  "clear",
  "uncertain",
  "flag",
  "touching",
  "existing-draft",
] as const)("clear adoption handles a %s scan as a whole", async (scenario) => {
  const { ref, db, draft, scan } = await fixture(`auto-scan-${scenario}`);
  if (scenario === "existing-draft")
    await storeAnnotation(ref, [box("draft", 50)], null);
  const prior = await readHead(ref, db);
  const first = box("first", 2);
  const proposal = await scan([
    { type: "add", box: first },
    scenario === "flag"
      ? { type: "flag", point: { x: 20, y: 20 } }
      : {
          type: "add",
          box: box("second", scenario === "touching" ? 3 : 20),
          uncertain: scenario === "uncertain",
        },
  ]);
  const outcome = await adoptClearImageSuggestions(ref, "reviewer");
  const detail = await changesetDetail(proposal.id, db);
  if (scenario === "clear" || scenario === "touching") {
    expect(outcome).toMatchObject({ remaining: 0, hasPendingScan: false });
    const current = (await readHead(ref, db))!;
    expect(current).toMatchObject({
      complete: true,
      document: {
        instances: [first, box("second", scenario === "touching" ? 3 : 20)],
      },
    });
    expect(detail.images[0]).toMatchObject({
      scanStatus: "confirmed",
      confirmedRevisionId: current.revisionId,
    });
    expect(await listAnnotationRevisions(ref, db)).toHaveLength(1);
    return;
  }
  expect(outcome).toMatchObject({ remaining: 2, hasPendingScan: true });
  expect(await readHead(ref, db)).toEqual(prior);
  expect(detail.images[0]?.scanStatus).toBe("pending");
  expect(detail.ops.map((row) => row.status)).toEqual(["pending", "pending"]);
  if (scenario !== "uncertain") return;
  const patches = await draft([
    { type: "add", box: box("patch-1", 40) },
    { type: "add", box: box("patch-2", 50) },
  ]);
  await submitChangeset(patches.id, "agent");
  expect(await adoptClearImageSuggestions(ref, "reviewer")).toMatchObject({
    accepted: 0,
    skipped: 1,
  });
  expect(await readHead(ref, db)).toBeNull();
  expect(
    (await changesetDetail(patches.id, db)).ops.map((op) => op.status),
  ).toEqual(["pending", "pending"]);
  expect(await listAnnotationRevisions(ref, db)).toHaveLength(0);
});

test("empty scans count as pending with zero operations and can confirm an unchanged empty draft", async () => {
  const { ref, db, scan } = await fixture("auto-empty-scan");
  await storeAnnotation(ref, [], null);
  const current = (await readHead(ref, db))!;
  const proposal = await scan([]);
  expect(await readReadings(ref, db)).toMatchObject({
    pendingAi: [],
    pendingScan: { changesetId: proposal.id, initial: false },
  });
  expect(await pendingImageQueue(ref.modelId, db)).toMatchObject([
    {
      digest: ref.digest,
      pendingAiCount: 0,
      hasPendingScan: true,
      needsCheck: 0,
    },
  ]);
  const row = (await listSampleOverviews(ref.modelId, db)).find(
    ({ digest }) => digest === ref.digest,
  );
  expect(row).toMatchObject({
    pendingAiCount: 0,
    hasPendingScan: true,
    hasPendingAi: true,
  });
  expect(await changesetTask(ref.modelId, proposal.id, db)).toMatchObject({
    summary: {
      id: proposal.id,
      kind: "redraw",
      pending: 0,
      unconfirmedScans: 1,
      waitingImages: 1,
    },
    detail: { ops: [], images: [{ scanStatus: "pending" }] },
  });
  await adoptClearImageSuggestions(ref, "reviewer");
  const head = (await readHead(ref, db))!;
  expect(head).toMatchObject({ complete: true, document: current.document });
  expect((await changesetDetail(proposal.id, db)).images[0]).toMatchObject({
    scanStatus: "confirmed",
    confirmedRevisionId: head.revisionId,
  });
  expect(await listAnnotationRevisions(ref, db)).toHaveLength(2);
  expect(await pendingImageQueue(ref.modelId, db)).toEqual([]);
});

test("drawing during scan confirmation settles only the patches the canvas resolves", async () => {
  const { ref, db, draft, scan } = await fixture("edited-scan-patches");
  const inferred = box("inferred", 5);
  const proposal = await scan([{ type: "add", box: inferred }]);
  const patches = await draft([
    { type: "add", box: box("suggested", 20) },
    { type: "add", box: box("untouched", 45) },
  ]);
  await submitChangeset(patches.id, "agent");
  await storeAnnotation(ref, [inferred, box("drawn", 21)], null, "reviewer", {
    kind: "confirmScan",
    changesetId: proposal.id,
    opIds: proposal.ids,
  });
  expect((await changesetDetail(patches.id, db)).ops).toMatchObject([
    { status: "rejected", conflict: "superseded" },
    { status: "pending", conflict: null },
  ]);
  const head = (await readHead(ref, db))!;
  expect(await listAnnotationRevisions(ref, db)).toHaveLength(1);
  expect((await changesetDetail(proposal.id, db)).receipts).toMatchObject([
    { opId: proposal.ids[0], revisionId: head.revisionId, source: "human" },
  ]);
});

test("reverting a multi-image calibration writes one revision per affected image", async () => {
  const { ref, db, digests } = await fixture("batch-revert-many");
  const proposal = await createChangeset(ref.modelId, "Two images", "agent");
  const subjects = [ref, { ...ref, digest: digests[1]! }];
  const ids = [];
  for (const { digest } of subjects) {
    ids.push(
      await appendChanges(
        proposal.id,
        digest,
        null,
        [
          { type: "add", box: box("a", 10) },
          { type: "add", box: box("b", 30) },
        ],
        "agent",
      ),
    );
  }
  await submitChangeset(proposal.id, "agent");
  for (const [index, subject] of subjects.entries()) {
    const outcome = await decideImageSuggestions(subject, "reviewer", {
      scope: "bulk",
      kind: "apply",
      ids: ids[index]!,
      expectedRevisionId: null,
    });
    expect(outcome).toMatchObject({ appliedCount: 2, skippedCount: 0 });
    expect(await listAnnotationRevisions(subject, db)).toHaveLength(1);
  }
  expect(await revertChangeset(proposal.id, "reviewer")).toEqual({
    revertedImages: 2,
    skippedImages: 0,
    revertedOps: 4,
    skippedOps: 0,
  });
  for (const subject of subjects) {
    expect(await listAnnotationRevisions(subject, db)).toMatchObject([
      { source: "revert", removedCount: 2 },
      { source: "human", addedCount: 2 },
    ]);
  }
});

test("bulk apply protects an occupied addition with two suggestions and again as the sole suggestion", async () => {
  const { ref, db, draft, apply } = await fixture("bulk-occupied-count");
  const neighbor = box("neighbor", 4);
  await storeAnnotation(ref, [neighbor], null, "reviewer", {
    kind: "save",
    complete: true,
  });
  const clear = box("clear", 40);
  const proposal = await draft([
    { type: "add", box: box("overlapping", 5) },
    { type: "add", box: clear },
  ]);
  await submitChangeset(proposal.id, "agent");
  expect(await apply(proposal)).toMatchObject({
    appliedCount: 1,
    skippedCount: 1,
    remaining: 1,
  });
  expect(await apply(proposal, [proposal.ids[0]!])).toMatchObject({
    appliedCount: 0,
    skippedCount: 1,
    remaining: 1,
  });
  expect((await changesetDetail(proposal.id, db)).ops[0]).toMatchObject({
    status: "pending",
    conflict: "site-occupied",
  });
  expect((await readHead(ref, db))?.document.instances).toEqual([
    neighbor,
    clear,
  ]);
});

test("bulk apply leaves a sole location flag pending", async () => {
  const { ref, db, draft, apply } = await fixture("bulk-sole-flag");
  const proposal = await draft([{ type: "flag", point: { x: 1, y: 2 } }]);
  await submitChangeset(proposal.id, "agent");
  expect(await apply(proposal)).toMatchObject({
    appliedCount: 0,
    skippedCount: 1,
    remaining: 1,
  });
  expect(await readHead(ref, db)).toBeNull();
});

test("one clear adoption confirms the scan before applying an independent calibration", async () => {
  const { ref, db, draft, scan } = await fixture("clear-scan-calibration");
  const first = box("scanned", 3),
    second = box("patch", 30);
  const proposal = await scan([{ type: "add", box: first }]);
  const patch = await draft([{ type: "add", box: second }]);
  await submitChangeset(patch.id, "agent");
  expect(await adoptClearImageSuggestions(ref, "reviewer")).toMatchObject({
    remaining: 0,
    hasPendingScan: false,
  });
  const head = (await readHead(ref, db))!;
  expect(head).toMatchObject({
    complete: true,
    document: { instances: [first, second] },
  });
  expect((await changesetDetail(proposal.id, db)).images[0]).toMatchObject({
    scanStatus: "confirmed",
  });
  expect((await changesetDetail(patch.id, db)).ops[0]).toMatchObject({
    status: "applied",
    appliedRevisionId: head.revisionId,
  });
  expect(
    (await listAnnotationRevisions(ref, db)).map((r) => r.changesetId),
  ).toEqual([patch.id, proposal.id]);
});

test("edited scan receipts reflect surviving, reclassified and deleted boxes", async () => {
  const { ref, db, scan } = await fixture("scan-effective-deltas");
  const boxes = [box("kept", 3), box("edited", 20), box("deleted", 40)];
  const proposal = await scan(boxes.map((box) => ({ type: "add", box })));
  const edited = { ...boxes[1]!, class: "empty" };
  const { revisionId } = await storeAnnotation(
    ref,
    [boxes[0]!, edited],
    null,
    "editor",
    {
      kind: "confirmScan",
      changesetId: proposal.id,
      opIds: proposal.ids,
    },
  );
  const detail = await changesetDetail(proposal.id, db);
  expect(detail.images[0]).toMatchObject({
    scanStatus: "confirmed",
    confirmedRevisionId: null,
  });
  expect(detail.ops).toMatchObject([
    {
      status: "applied",
      appliedRevisionId: revisionId,
      appliedDelta: { before: [], after: [boxes[0]] },
    },
    {
      status: "applied",
      appliedRevisionId: revisionId,
      appliedDelta: { before: [], after: [edited] },
    },
    {
      status: "rejected",
      conflict: "superseded",
      decidedBy: "editor",
      appliedRevisionId: null,
      appliedDelta: null,
    },
  ]);
});

test("draft conversion supersedes the scan and only confirmed scan members count in revert", async () => {
  const { ref, db, scan } = await fixture("draft-conversion");
  const human = await storeAnnotation(ref, [], null, "reviewer", {
    kind: "save",
    complete: true,
  });
  const boxes = [box("one", 4)];
  const proposal = await scan([{ type: "add", box: boxes[0]! }]);
  expect((await revertChangeset(proposal.id, "reviewer")).skippedImages).toBe(
    0,
  );
  await storeAnnotation(ref, boxes, human.revisionId, "reviewer", {
    kind: "save",
    complete: false,
    settleScanId: proposal.id,
  });
  expect(await readHead(ref, db)).toMatchObject({
    complete: false,
    document: { instances: boxes },
  });
  expect((await changesetDetail(proposal.id, db)).images[0]?.scanStatus).toBe(
    "superseded",
  );
  expect((await revertChangeset(proposal.id, "reviewer")).skippedImages).toBe(
    0,
  );
  const rejected = await scan([{ type: "remove", boxId: "one" }]);
  await rejectImageScan(
    ref,
    rejected.id,
    (await readHead(ref, db))!.revisionId,
    "reviewer",
  );
  expect((await revertChangeset(rejected.id, "reviewer")).skippedImages).toBe(
    0,
  );
});

test("invalid box geometry and duplicate box IDs throw ValidationError in changesets and direct saves", async () => {
  const { ref, db } = await fixture("invalid-geometry");
  const proposal = await createChangeset(ref.modelId, "invalid", "agent");
  const baseRevisionId = (await readHead(ref, db))?.revisionId ?? null;
  await expect(
    appendChanges(
      proposal.id,
      ref.digest,
      baseRevisionId,
      [
        {
          type: "add",
          box: {
            id: "oob",
            class: "ungerminated",
            bbox: { x: 99999, y: 0, width: 4, height: 4 },
          },
        },
      ],
      "agent",
    ),
  ).rejects.toBeInstanceOf(ValidationError);
  await storeAnnotation(ref, [box("src", 2)], null);
  await expect(
    appendChanges(
      proposal.id,
      ref.digest,
      (await readHead(ref, db))!.revisionId,
      [
        {
          type: "split",
          sourceBoxId: "src",
          boxes: [box("dup", 2), box("dup", 10)],
        },
      ],
      "agent",
    ),
  ).rejects.toBeInstanceOf(ValidationError);
  await expect(
    storeAnnotation(
      ref,
      [box("dup", 2), box("dup", 10)],
      (await readHead(ref, db))!.revisionId,
    ),
  ).rejects.toBeInstanceOf(ValidationError);
  await expect(
    storeAnnotation(
      ref,
      [
        {
          id: "oob",
          class: "ungerminated",
          bbox: { x: 99999, y: 0, width: 4, height: 4 },
        },
      ],
      (await readHead(ref, db))!.revisionId,
    ),
  ).rejects.toBeInstanceOf(ValidationError);
});
