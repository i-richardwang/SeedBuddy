import { describe, expect, test } from "bun:test";

import { deltaFor, type SemanticOp } from "./changesets";
import {
  decideImageAnnotation,
  type ImageAnnotationState,
  type PendingOp,
} from "./decide";
import { AnnotationConflictError } from "./errors";

const box = (id: string, x: number, name = "live") => ({
  id,
  class: name,
  bbox: { x, y: 0, width: 5, height: 5 },
});
type Box = ReturnType<typeof box>;

const head = (instances: Box[], complete = true) => ({
  revisionId: "head",
  complete,
  instances,
});
const pending = (
  id: string,
  op: SemanticOp,
  base: Box[] = [],
  row: Partial<PendingOp> = {},
): PendingOp => ({
  id,
  changesetId: "patch",
  fullScan: false,
  op,
  delta: deltaFor(op, base),
  conflict: null,
  ...row,
});
const scanned = (id: string, x: number, changesetId = "scan") =>
  pending(id, { type: "add", box: box(id, x) }, [], {
    changesetId,
    fullScan: true,
  });
const state = (
  over: Partial<ImageAnnotationState> = {},
): ImageAnnotationState => ({
  head: null,
  classes: ["live", "dead"],
  ops: [],
  scans: [],
  ...over,
});
const scanOf = (changesetId = "scan", intact = true) => ({
  changesetId,
  baseRevisionId: null,
  intact,
});

describe("saving the canvas", () => {
  test("a draft leaves the scan pending unless it was drawn from it", () => {
    const before = state({ ops: [scanned("s", 10)], scans: [scanOf()] });
    const save = {
      kind: "save" as const,
      instances: [box("mine", 60)],
      complete: false,
    };
    expect(decideImageAnnotation(before, save)).toMatchObject({
      revision: { complete: false, source: "human", changesetId: null },
      outcome: { pendingIds: ["s"], hasPendingScan: true },
    });
    const settled = decideImageAnnotation(before, {
      ...save,
      settleScanId: "scan",
    });
    expect(settled.scans).toEqual(new Map([["scan", "superseded"]]));
    expect(settled.ops.get("s")).toEqual({
      status: "rejected",
      reason: "superseded",
    });
    expect(settled.outcome).toEqual({
      remaining: 0,
      pendingIds: [],
      hasPendingScan: false,
    });
  });

  test("an edit keeps the confirmation and supersedes the patches it resolves", () => {
    const a = box("a", 0),
      b = box("b", 50);
    const decision = decideImageAnnotation(
      state({
        head: head([a, b]),
        ops: [
          pending("on-a", { type: "remove", boxId: "a" }, [a]),
          pending("on-b", { type: "remove", boxId: "b" }, [b]),
        ],
      }),
      { kind: "save", instances: [box("a", 0, "dead"), b], complete: false },
    );
    expect(decision.revision?.complete).toBe(true);
    expect([...decision.ops.keys()]).toEqual(["on-a"]);
    expect(decision.outcome.pendingIds).toEqual(["on-b"]);
  });

  test("a class the model does not define is refused", () => {
    expect(() =>
      decideImageAnnotation(state(), {
        kind: "save",
        instances: [box("a", 0, "unknown")],
        complete: true,
      }),
    ).toThrow();
  });
});

describe("confirming a scan", () => {
  const before = state({
    ops: [scanned("s", 10), scanned("t", 40)],
    scans: [scanOf()],
  });
  const confirm = (instances: Box[], opIds = ["s", "t"]) =>
    decideImageAnnotation(before, {
      kind: "confirmScan",
      changesetId: "scan",
      opIds,
      instances,
    });

  test("as it stands credits the proposal with the revision", () => {
    const decision = confirm([box("s", 10), box("t", 40)]);
    expect(decision.revision).toMatchObject({
      complete: true,
      changesetId: "scan",
    });
    expect(decision.scans).toEqual(new Map([["scan", "confirmed"]]));
    expect([...decision.ops.values()].map(({ status }) => status)).toEqual([
      "applied",
      "applied",
    ]);
  });

  test("with edits belongs to the reviewer and drops what they removed", () => {
    const moved = box("s", 12);
    const decision = confirm([moved]);
    expect(decision.revision?.changesetId).toBeNull();
    expect(decision.ops.get("s")).toEqual({
      status: "applied",
      delta: { before: [], after: [moved] },
    });
    expect(decision.ops.get("t")).toEqual({
      status: "rejected",
      reason: "superseded",
    });
  });

  test("fails when the reviewer saw other operations", () => {
    expect(() => confirm([], ["s"])).toThrow(AnnotationConflictError);
    expect(() =>
      decideImageAnnotation(state(), {
        kind: "rejectScan",
        changesetId: "scan",
      }),
    ).toThrow(AnnotationConflictError);
  });
});

describe("deciding suggestions", () => {
  const crowded = state({
    head: head([box("a", 0)]),
    ops: [
      pending("near", { type: "add", box: box("near", 1) }),
      pending("far", { type: "add", box: box("far", 60) }),
    ],
  });

  test("a bulk decision applies what fits and derives the conflicts left behind", () => {
    const decision = decideImageAnnotation(crowded, {
      kind: "applySuggestions",
      ids: ["near", "far"],
      scope: "bulk",
    });
    expect([...decision.ops.keys()]).toEqual(["far"]);
    expect(decision.revision).toMatchObject({
      complete: true,
      changesetId: "patch",
    });
    expect(decision.conflicts).toEqual(new Map([["near", "site-occupied"]]));
  });

  test("a focused decision may crowd an occupied site and change the class", () => {
    const decision = decideImageAnnotation(crowded, {
      kind: "applySuggestions",
      ids: ["near"],
      scope: "focused",
      reclassify: "dead",
    });
    expect(decision.revision?.instances).toEqual([
      box("a", 0),
      box("near", 1, "dead"),
    ]);
  });

  test("rejecting writes no revision and frees overlapping suggestions", () => {
    const overlapping = state({
      ops: ["x", "y"].map((id, at) =>
        pending(id, { type: "add", box: box(id, at) }, [], {
          conflict: "pending-overlap",
        }),
      ),
    });
    const decision = decideImageAnnotation(overlapping, {
      kind: "rejectSuggestions",
      ids: ["x"],
    });
    expect(decision.revision).toBeNull();
    expect(decision.ops.get("x")).toEqual({ status: "rejected", reason: null });
    expect(decision.conflicts).toEqual(new Map([["y", null]]));
  });
});

test("clear adoption takes a whole scan or leaves it to a reviewer", () => {
  const adopt = (...ops: PendingOp[]) =>
    decideImageAnnotation(state({ ops, scans: [scanOf()] }), {
      kind: "adoptClear",
    });
  expect(adopt(scanned("s", 10)).revision).toMatchObject({
    complete: true,
    changesetId: "scan",
  });
  const unsure = pending(
    "t",
    { type: "add", box: box("t", 40), uncertain: true },
    [],
    { changesetId: "scan", fullScan: true },
  );
  expect(adopt(scanned("s", 10), unsure)).toMatchObject({
    revision: null,
    outcome: { remaining: 2, hasPendingScan: true },
  });
});

test("a submitted scan supersedes older scans and a submitted patch does not", () => {
  const ops = [scanned("old", 10, "older"), scanned("new", 10, "newer")];
  const scans = [scanOf("newer"), scanOf("older")];
  const submitted = decideImageAnnotation(state({ ops, scans }), {
    kind: "submitProposal",
    changesetId: "newer",
  });
  expect(submitted.scans).toEqual(new Map([["older", "superseded"]]));
  expect(submitted.outcome.pendingIds).toEqual(["new"]);
  expect(
    decideImageAnnotation(state({ ops: ops.slice(0, 1), scans: [scans[1]!] }), {
      kind: "submitProposal",
      changesetId: "patch",
    }).scans.size,
  ).toBe(0);
});

describe("reverting", () => {
  test("a scan is undone only while its revision is the head", () => {
    const revert = (confirmedRevisionId: string) =>
      decideImageAnnotation(state({ head: head([box("s", 10)]) }), {
        kind: "revertScan",
        changesetId: "scan",
        confirmedRevisionId,
        opIds: ["s"],
        before: { instances: [], complete: false },
      });
    expect(revert("head")).toMatchObject({
      revision: { source: "revert", complete: false, instances: [] },
      scans: new Map([["scan", "reverted"]]),
    });
    expect(revert("earlier").revision).toBeNull();
  });

  test("a patch edited since keeps its receipt and says why", () => {
    const decision = decideImageAnnotation(
      state({ head: head([box("a", 0), box("b", 50)]) }),
      {
        kind: "revertPatches",
        changesetId: "patch",
        ops: [
          { id: "a", inverse: { before: [box("a", 0)], after: [] } },
          { id: "b", inverse: null },
        ],
      },
    );
    expect(decision.revision?.instances).toEqual([box("b", 50)]);
    expect(decision.ops).toEqual(
      new Map([
        ["a", { status: "reverted" }],
        ["b", { status: "revert-refused", reason: "later-edit" }],
      ]),
    );
  });
});
