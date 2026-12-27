import { describe, expect, test } from "bun:test";

import {
  type EditingAction,
  type EditingState,
  type Opening,
  openingOf,
  projectEditing,
  reduceEditing,
  startEditing,
} from "./editing";
import type { Review } from "./readings";
import type { AnnotationInstance } from "./schema";

const box = (id: string, x = 0) => ({
  id,
  class: "live",
  bbox: { x, y: 0, width: 5, height: 5 },
});
const CHANGESET = crypto.randomUUID();
const digest = "a".repeat(64);

function reading({
  revisionId = null,
  boxes = null,
  scan = null,
}: {
  revisionId?: string | null;
  boxes?: AnnotationInstance[] | null;
  scan?: AnnotationInstance[] | null;
} = {}): Review {
  return {
    revisionId,
    ref: { modelId: "live", digest },
    filename: "frame.jpg",
    width: 100,
    height: 100,
    complete: false,
    detection: null,
    progress: null,
    validation: false,
    annotation: boxes && {
      schemaVersion: 1,
      image: { digest, width: 100, height: 100 },
      instances: boxes,
    },
    pendingScan: scan && {
      changesetId: CHANGESET,
      initial: true,
      instances: scan,
    },
    pendingAi: (scan ?? []).map((item) => ({
      id: item.id,
      changesetId: CHANGESET,
      changesetTitle: "Sweep",
      fullScan: true,
      op: { type: "add", box: item },
      delta: { before: [], after: [item] },
      conflict: null,
      createdAt: "2026-08-01T00:00:00Z",
    })),
  };
}

const run = (state: EditingState, ...actions: EditingAction[]) =>
  actions.reduce(reduceEditing, state);
const replace = (
  served: Opening,
  ...instances: ReturnType<typeof box>[]
): EditingAction => ({
  type: "change",
  served,
  change: { type: "replace", instances },
});

const first = openingOf(reading({ revisionId: "r1", boxes: [box("a")] }));
const newer = openingOf(
  reading({ revisionId: "r2", boxes: [box("a"), box("other", 50)] }),
);

describe("an image without edits", () => {
  test("shows whatever the server serves", () => {
    const state = startEditing("live");
    expect(projectEditing(state, first).instances).toEqual([box("a")]);
    expect(projectEditing(state, newer)).toMatchObject({
      expectedRevisionId: "r2",
      dirty: false,
      conflicted: false,
    });
  });

  test("still follows the server once every edit is undone", () => {
    const state = run(startEditing("live"), replace(first, box("b")), {
      type: "change",
      served: first,
      change: { type: "undo" },
    });
    expect(projectEditing(state, first)).toMatchObject({
      dirty: false,
      canRedo: true,
    });
    expect(projectEditing(state, newer)).toMatchObject({
      instances: newer.instances,
      canRedo: false,
      conflicted: false,
    });
  });

  test("keeps the selection only while its box exists", () => {
    const state = run(startEditing("live"), { type: "select", id: "other" });
    expect(projectEditing(state, newer).selected?.id).toBe("other");
    expect(projectEditing(state, first).selected).toBeNull();
  });
});

describe("an edited draft", () => {
  const edited = run(startEditing("live"), replace(first, box("mine")));

  test("survives an external revision and reports the conflict", () => {
    expect(projectEditing(edited, first).conflicted).toBe(false);
    expect(projectEditing(edited, newer)).toMatchObject({
      instances: [box("mine")],
      expectedRevisionId: "r1",
      dirty: true,
      conflicted: true,
    });
  });

  test("discarding it reveals the newer revision", () => {
    expect(
      projectEditing(run(edited, { type: "discard" }), newer),
    ).toMatchObject({ instances: newer.instances, conflicted: false });
  });

  test("queued edits and submissions cannot change a save in flight", () => {
    const submitted = run(edited, {
      type: "submit",
      served: first,
      confirming: true,
    });
    const queued = run(
      submitted,
      replace(first, box("other")),
      { type: "change", served: first, change: { type: "undo" } },
      { type: "change", served: first, change: { type: "redo" } },
      { type: "submit", served: first, confirming: false },
    );
    expect(queued).toBe(submitted);
    expect(projectEditing(queued, first)).toMatchObject({
      instances: [box("mine")],
      saving: "confirm",
    });
    const retry = run(
      queued,
      { type: "failed" },
      { type: "change", served: first, change: { type: "undo" } },
    );
    expect(projectEditing(retry, first).instances).toEqual(first.instances);
  });

  test("a refused save keeps the boxes", () => {
    const submitted = run(edited, {
      type: "submit",
      served: first,
      confirming: true,
    });
    expect(projectEditing(submitted, first).saving).toBe("confirm");
    expect(
      projectEditing(run(submitted, { type: "refused" }), first),
    ).toMatchObject({
      instances: [box("mine")],
      saving: null,
      conflicted: true,
    });
    expect(
      projectEditing(run(submitted, { type: "failed" }), first),
    ).toMatchObject({
      instances: [box("mine")],
      saving: null,
      conflicted: false,
    });
  });

  test("a save in flight is not reported as a conflict with its own result", () => {
    const submitted = run(edited, {
      type: "submit",
      served: first,
      confirming: false,
    });
    expect(projectEditing(submitted, newer)).toMatchObject({
      instances: [box("mine")],
      saving: "draft",
      conflicted: false,
    });
  });
});

describe("a stored result", () => {
  const stored = run(
    startEditing("live"),
    replace(first, box("mine")),
    { type: "submit", served: first, confirming: false },
    {
      type: "stored",
      served: first,
      revisionId: "r2",
      instances: [box("mine")],
    },
  );

  test("stands in until the next reading arrives", () => {
    expect(projectEditing(stored, first)).toMatchObject({
      instances: [box("mine")],
      expectedRevisionId: "r2",
      dirty: false,
    });
    expect(projectEditing(stored, newer).instances).toEqual(newer.instances);
  });

  test("is the base of edits made before the next reading arrives", () => {
    const again = run(stored, replace(first, box("mine"), box("more", 20)));
    expect(projectEditing(again, first)).toMatchObject({
      expectedRevisionId: "r2",
      conflicted: false,
    });
    const caughtUp = openingOf(
      reading({ revisionId: "r2", boxes: [box("mine")] }),
    );
    expect(projectEditing(again, caughtUp).conflicted).toBe(false);
  });

  test("is cleared on discard even when the served reading has not changed", () => {
    expect(
      projectEditing(run(stored, { type: "discard" }), first),
    ).toMatchObject({
      instances: first.instances,
      expectedRevisionId: "r1",
      dirty: false,
    });
  });
});

describe("a pending scan", () => {
  const scanned = openingOf(reading({ scan: [box("s")] }));

  test("opens as a candidate that names the operations it shows", () => {
    expect(projectEditing(startEditing("live"), scanned)).toMatchObject({
      origin: "pending",
      scan: { changesetId: CHANGESET, opIds: ["s"] },
      dirty: false,
    });
  });

  test("a changed scan conflicts with edits made on it", () => {
    const edited = run(startEditing("live"), replace(scanned, box("mine")));
    const rescanned = openingOf(reading({ scan: [box("s"), box("t", 30)] }));
    expect(projectEditing(edited, rescanned)).toMatchObject({
      instances: [box("mine")],
      conflicted: true,
    });
  });

  test("loading a detection leaves the scan behind and drops the selection", () => {
    const loaded = run(
      startEditing("live"),
      { type: "select", id: "s" },
      {
        type: "change",
        served: scanned,
        change: { type: "restart", origin: "detection", instances: [box("s")] },
      },
    );
    expect(projectEditing(loaded, scanned)).toMatchObject({
      origin: "detection",
      scan: null,
      selected: null,
      dirty: true,
    });
  });
});
