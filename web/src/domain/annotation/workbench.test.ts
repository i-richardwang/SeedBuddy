import { describe, expect, test } from "bun:test";

import {
  OPEN_CANVAS,
  projectWorkbench,
  reduceWorkbench,
  type WorkbenchAction,
  type WorkbenchFacts,
} from "./workbench";

const REVIEWED: WorkbenchFacts = {
  locked: false,
  busy: false,
  conflicted: false,
  dirty: false,
  confirmed: true,
  scan: null,
  scanOnCanvas: false,
  suggestionIds: [],
};
const REDRAW: Partial<WorkbenchFacts> = {
  scan: { initial: false, instances: [] },
  scanOnCanvas: true,
};
const circle = { x: 5, y: 5, radius: 4 };
const preview = { id: "r1", instances: [] };

const open = (...actions: WorkbenchAction[]) =>
  actions.reduce(reduceWorkbench, OPEN_CANVAS);
const view = (
  facts: Partial<WorkbenchFacts> = {},
  ...actions: WorkbenchAction[]
) => projectWorkbench(open(...actions), { ...REVIEWED, ...facts });

describe("modes", () => {
  test("the lock decides between browsing and editing", () => {
    expect(view()).toMatchObject({
      mode: { kind: "edit" },
      editable: true,
      drawable: true,
    });
    expect(view({ locked: true })).toMatchObject({
      mode: { kind: "browse" },
      editable: false,
      drawable: false,
      ready: true,
      toolbar: true,
    });
  });

  test("a redraw is held against the canonical boxes only while it is on the canvas", () => {
    const held: WorkbenchAction = { type: "before", held: true };
    expect(view(REDRAW, held)).toMatchObject({
      mode: { kind: "compare" },
      editable: false,
      ready: false,
      toolbar: true,
      comparable: true,
      notice: "redraw",
    });
    expect(view({}, held).mode.kind).toBe("edit");
    expect(view({ ...REDRAW, scanOnCanvas: false }, held).mode.kind).toBe(
      "edit",
    );
    expect(view(REDRAW, held, { type: "before", held: false }).mode.kind).toBe(
      "edit",
    );
  });

  test("a focused suggestion lasts while it is pending", () => {
    const focus: WorkbenchAction = { type: "focusSuggestion", id: "op" };
    expect(view({ suggestionIds: ["op"] }, focus)).toMatchObject({
      mode: { kind: "suggestion", before: false },
      focusedId: "op",
    });
    expect(
      view({ suggestionIds: ["op"] }, focus, { type: "before", held: true }),
    ).toMatchObject({
      mode: { kind: "suggestion", before: true },
      editable: true,
      drawable: false,
    });
    expect(view({ suggestionIds: ["next"] }, focus)).toMatchObject({
      mode: { kind: "edit" },
      focusedId: null,
    });
  });

  test("repeated visits to one place are distinct", () => {
    const visit: WorkbenchAction = { type: "visitCheck", id: "check" };
    expect(view({}, visit).visit).toEqual({ id: "check", count: 1 });
    expect(view({}, visit, visit).visit).toEqual({ id: "check", count: 2 });
    expect(view({}, visit, { type: "leaveVisit" }).visit).toBeNull();
  });
});

describe("tools over the canvas", () => {
  const facts = { suggestionIds: ["op"] };
  const focus: WorkbenchAction = { type: "focusSuggestion", id: "op" };
  const frame: WorkbenchAction = { type: "frameDish", circle };
  const history: WorkbenchAction = { type: "openHistory" };

  test("history covers an unsaved framing and returns to it", () => {
    expect(view(facts, focus, frame)).toMatchObject({
      mode: { kind: "dish" },
      circle,
      toolbar: false,
      editable: false,
      ready: false,
      framable: true,
    });
    expect(view(facts, focus, frame, history)).toMatchObject({
      mode: { kind: "history" },
      circle,
      framable: false,
    });
    const closed = open(focus, frame, history, { type: "closeHistory" });
    expect(closed).toEqual(open(focus, frame));
    expect(reduceWorkbench(closed, { type: "endFraming" })).toEqual(
      open(focus),
    );
  });

  test("ending the framing beneath the history keeps the history open", () => {
    expect(
      view(facts, focus, frame, history, { type: "endFraming" }),
    ).toMatchObject({
      mode: { kind: "history" },
      circle: null,
      focusedId: "op",
    });
  });

  test("a preview is read-only and belongs to the history", () => {
    const show: WorkbenchAction = { type: "preview", preview };
    expect(view({}, show).mode.kind).toBe("edit");
    expect(view({}, history, show)).toMatchObject({
      mode: { kind: "preview", preview },
      notice: "preview",
      editable: false,
      ready: false,
      commit: { enabled: false },
    });
    expect(view({}, history, show, { type: "closeHistory" }).mode.kind).toBe(
      "edit",
    );
  });

  test("a held comparison ends when a tool opens and cannot start beneath it", () => {
    const held: WorkbenchAction = { type: "before", held: true };
    const close: WorkbenchAction = { type: "closeHistory" };
    expect(view(REDRAW, held, history, close).mode.kind).toBe("edit");
    expect(view(REDRAW, history, held, close).mode.kind).toBe("edit");
    expect(view(REDRAW, held, frame, { type: "endFraming" }).mode.kind).toBe(
      "edit",
    );
  });
});

test("one notice shows, the most urgent first", () => {
  const conflicting = {
    scan: { initial: false, instances: null },
    scanOnCanvas: true,
  };
  const history: WorkbenchAction[] = [
    { type: "openHistory" },
    { type: "preview", preview },
  ];
  expect(view({ ...conflicting, conflicted: true }, ...history).notice).toBe(
    "conflict",
  );
  expect(view(conflicting, ...history).notice).toBe("scanConflict");
  expect(view(REDRAW, ...history).notice).toBe("preview");
  expect(view(REDRAW).notice).toBe("redraw");
  expect(view(REDRAW, { type: "openHistory" }).notice).toBeNull();
  expect(view().notice).toBeNull();
});

describe("the next step", () => {
  const scan = { initial: true, instances: [] };
  test.each<
    [string, Partial<WorkbenchFacts>, "confirm" | "save" | "advance" | null]
  >([
    ["an unconfirmed image is confirmed", { confirmed: false }, "confirm"],
    ["a scan is confirmed", { scan, scanOnCanvas: true }, "confirm"],
    ["edits of a confirmed image are saved", { dirty: true }, "save"],
    ["pending suggestions come first", { suggestionIds: ["op"] }, null],
    ["a settled image is left", {}, "advance"],
  ])("%s", (_, facts, next) => {
    expect(view(facts).commit).toMatchObject({ next, enabled: true });
  });

  test("nothing is stored while busy, conflicted or without a drawable scan", () => {
    for (const facts of [
      { busy: true },
      { conflicted: true },
      { scan: { initial: true, instances: null }, scanOnCanvas: true },
    ])
      expect(view({ dirty: true, ...facts }).commit.enabled).toBe(false);
  });

  test("a scan can be kept as a draft or rejected", () => {
    expect(view({ scan, scanOnCanvas: true }).commit).toMatchObject({
      draftable: true,
      storable: true,
      scanRejectable: true,
    });
    expect(view({ dirty: true }).commit).toMatchObject({
      draftable: false,
      storable: true,
      scanRejectable: false,
    });
    expect(view().commit.storable).toBe(false);
  });
});
