import { expect, test } from "bun:test";

import { openDraft, reduceDraft } from "./draft";
import type { AnnotationInstance, ReviewSource } from "./schema";

const from = (origin: ReviewSource, instances: AnnotationInstance[]) => ({
  instances,
  origin,
});

const box: AnnotationInstance = {
  id: "one",
  class: "seed",
  bbox: { x: 0, y: 0, width: 2, height: 3 },
};

const other: AnnotationInstance = {
  id: "two",
  class: "seed",
  bbox: { x: 1, y: 1, width: 2, height: 3 },
};

test("undo and redo change the draft", () => {
  const initial = openDraft(from("review", [box]));
  const replaced = reduceDraft(initial, { type: "replace", instances: [] });
  const undone = reduceDraft(replaced, { type: "undo" });
  expect(undone.instances).toEqual([box]);
  expect(undone.past).toEqual([]);
  expect(reduceDraft(undone, { type: "redo" }).instances).toEqual([]);
  expect(
    reduceDraft(initial, { type: "replace", instances: [{ ...box }] }),
  ).toBe(initial);
});

test("the draft begins from the boxes shown", () => {
  const draft = openDraft(from("review", [box]));
  expect(draft.instances).toEqual([box]);
  expect(draft.past).toEqual([]);
  expect(draft.future).toEqual([]);
});

test("an empty saved review stays empty", () => {
  expect(openDraft(from("review", [])).instances).toEqual([]);
});

test("restarting from a reading changes the lineage; edits keep it; undo restores both", () => {
  const initial = openDraft(from("review", [box]));
  const restarted = reduceDraft(initial, {
    type: "restart",
    instances: [other],
    origin: "pending",
  });
  expect(restarted.origin).toBe("pending");
  const edited = reduceDraft(restarted, { type: "replace", instances: [] });
  expect(edited.origin).toBe("pending");
  const undone = reduceDraft(reduceDraft(edited, { type: "undo" }), {
    type: "undo",
  });
  expect(undone).toMatchObject({ instances: [box], origin: "review" });
  expect(reduceDraft(undone, { type: "redo" }).origin).toBe("pending");
});
