import { assertInstanceClasses } from "../models/classes";
import {
  applyDelta,
  type BoxDelta,
  type Conflict,
  conflictsWithPending,
  deltaFor,
  diffBoxes,
  locationFlag,
  mayBeSameObject,
  projectScan,
  reclassifyOperation,
  type SemanticOp,
} from "./changesets";
import { AnnotationConflictError } from "./errors";
import type { AnnotationInstance } from "./schema";

/** An operation of a submitted proposal that still waits for a reviewer. */
export interface PendingOp {
  id: string;
  changesetId: string;
  fullScan: boolean;
  op: SemanticOp;
  delta: BoxDelta;
  /** The conflict stored by the previous commit; every commit derives it anew. */
  conflict: string | null;
}

interface PendingScan {
  changesetId: string;
  baseRevisionId: string | null;
  /** No operation of the scan was settled on its own. */
  intact: boolean;
}

/** One image and model: the head revision and the proposals waiting on it. */
export interface ImageAnnotationState {
  head: {
    revisionId: string;
    complete: boolean;
    instances: AnnotationInstance[];
  } | null;
  classes: readonly string[];
  /** Pending operations in review order. */
  ops: readonly PendingOp[];
  /** Pending scans, newest first. */
  scans: readonly PendingScan[];
}

export type AnnotationCommand =
  /** Stores the canvas. `complete` confirms the image; `settleScanId` turns that scan into the draft. */
  | {
      kind: "save";
      instances: AnnotationInstance[];
      complete: boolean;
      settleScanId?: string;
    }
  | {
      kind: "confirmScan";
      changesetId: string;
      opIds: readonly string[];
      instances: AnnotationInstance[];
    }
  | { kind: "rejectScan"; changesetId: string }
  | {
      kind: "applySuggestions";
      ids: readonly string[];
      scope: "focused" | "bulk";
      reclassify?: string;
    }
  | { kind: "rejectSuggestions"; ids: readonly string[] }
  /** Confirms a pending scan that is clear as a whole or, without one, applies the clear suggestions. */
  | { kind: "adoptClear" }
  | { kind: "restore"; instances: AnnotationInstance[]; complete: boolean }
  | { kind: "import"; instances: AnnotationInstance[] }
  /** The proposal was just frozen and is part of the pending state. */
  | { kind: "submitProposal"; changesetId: string }
  /** Undoes an as-is confirmation while its revision is still the head. */
  | {
      kind: "revertScan";
      changesetId: string;
      confirmedRevisionId: string;
      opIds: readonly string[];
      before: { instances: AnnotationInstance[]; complete: boolean };
    }
  /** `inverse` is null once a later revision touched the boxes of that operation. */
  | {
      kind: "revertPatches";
      changesetId: string;
      ops: readonly { id: string; inverse: BoxDelta | null }[];
    };

interface RevisionDraft {
  instances: AnnotationInstance[];
  complete: boolean;
  /** The edit as the reviewer made it. */
  ops: SemanticOp[];
  source: "human" | "import" | "revert";
  /** The proposal this revision carries out as it stands, if exactly one. */
  changesetId: string | null;
}

type ScanSettlement = "confirmed" | "rejected" | "superseded" | "reverted";

export type OpSettlement =
  | { status: "applied"; delta: BoxDelta }
  | { status: "rejected"; reason: "superseded" | null }
  | { status: "reverted" }
  | { status: "revert-refused"; reason: "later-edit" };

interface Transition {
  revision: RevisionDraft | null;
  scans: ReadonlyMap<string, ScanSettlement>;
  ops: ReadonlyMap<string, OpSettlement>;
}

export interface AnnotationDecision extends Transition {
  /** Pending operations whose conflict changed. */
  conflicts: ReadonlyMap<string, Conflict | null>;
  /** What still waits for a reviewer. */
  outcome: {
    remaining: number;
    pendingIds: string[];
    hasPendingScan: boolean;
  };
}

const SUPERSEDED = { status: "rejected", reason: "superseded" } as const;
const NOTHING: Transition = {
  revision: null,
  scans: new Map(),
  ops: new Map(),
};

const headInstances = (state: ImageAnnotationState) =>
  state.head?.instances ?? [];

function pendingScan(state: ImageAnnotationState, changesetId: string) {
  const scan = state.scans.find((row) => row.changesetId === changesetId);
  if (!scan)
    throw new AnnotationConflictError("The AI scan is no longer pending");
  return {
    ...scan,
    ops: state.ops.filter((row) => row.changesetId === changesetId),
  };
}

/** The scan drawn over the head, preserving independent edits. */
function scanProposal(
  state: ImageAnnotationState,
  ops: readonly PendingOp[],
): AnnotationInstance[] {
  const instances = projectScan(
    headInstances(state),
    ops.map((row) => row.delta),
    "human",
  );
  if (!instances)
    throw new AnnotationConflictError(
      "The scan conflicts with the current annotation",
    );
  return instances;
}

function supersedeScans(
  state: ImageAnnotationState,
  superseded: (changesetId: string) => boolean,
) {
  const ids = new Set(
    state.scans
      .map(({ changesetId }) => changesetId)
      .filter((id) => superseded(id)),
  );
  return {
    scans: [...ids].map((id) => [id, "superseded"] as const),
    ops: state.ops
      .filter((row) => ids.has(row.changesetId))
      .map((row) => [row.id, SUPERSEDED] as const),
  };
}

/** Canvas changes supersede the patches they resolve. */
function supersedePatches(state: ImageAnnotationState, edits: SemanticOp[]) {
  const drawn = edits.flatMap((op) => (op.type === "add" ? [op.box] : []));
  const touched = new Set(
    edits.flatMap((op) =>
      op.type === "add" ? [op.box.id] : "boxId" in op ? [op.boxId] : [],
    ),
  );
  const resolved = (row: PendingOp) => {
    const { op, delta } = row;
    return (
      delta.before.some((box) => touched.has(box.id)) ||
      (op.type === "add" && touched.has(op.box.id)) ||
      drawn.some((box) =>
        op.type === "add"
          ? mayBeSameObject(box, op.box)
          : locationFlag(op) &&
            conflictsWithPending({ before: [], after: [box] }, row),
      )
    );
  };
  return state.ops
    .filter((row) => !row.fullScan && resolved(row))
    .map((row) => [row.id, SUPERSEDED] as const);
}

/** Why this pending operation cannot apply to `instances` alongside the rest of the queue. */
function pendingConflict(
  row: PendingOp,
  instances: AnnotationInstance[],
  classes: readonly string[],
  queue: readonly PendingOp[],
): Conflict | null {
  if (locationFlag(row.op)) return null;
  const sibling = (other: PendingOp) =>
    row.fullScan && other.fullScan && row.changesetId === other.changesetId;
  if (
    queue.some(
      (other) =>
        other.id !== row.id &&
        !sibling(other) &&
        conflictsWithPending(row.delta, other),
    )
  )
    return "pending-overlap";
  if (!row.delta.after.every((box) => classes.includes(box.class)))
    return "class-unavailable";
  const result = applyDelta(instances, row.delta, "protected");
  return "conflict" in result ? result.conflict : null;
}

function save(
  state: ImageAnnotationState,
  command: Extract<AnnotationCommand, { kind: "save" }>,
): Transition {
  const { instances, complete, settleScanId } = command;
  if (settleScanId) scanProposal(state, pendingScan(state, settleScanId).ops);
  const edits = diffBoxes(headInstances(state), instances);
  const superseded = supersedeScans(
    state,
    (id) => complete || id === settleScanId,
  );
  return {
    revision: {
      instances,
      complete: complete || (!settleScanId && !!state.head?.complete),
      ops: edits,
      source: "human",
      changesetId: null,
    },
    scans: new Map(superseded.scans),
    ops: new Map([...superseded.ops, ...supersedePatches(state, edits)]),
  };
}

/** What an edited confirmation kept of one scan operation, or null when the canvas undid it. */
function survivingDelta(
  { before, after }: BoxDelta,
  canvas: ReadonlyMap<string, AnnotationInstance>,
): BoxDelta | null {
  const surviving = after.flatMap((box) => canvas.get(box.id) ?? []);
  const restoredSource = before.some(
    (box) => canvas.has(box.id) && !after.some((next) => next.id === box.id),
  );
  if ((after.length && !surviving.length) || restoredSource) return null;
  return { before, after: surviving };
}

function confirmScan(
  state: ImageAnnotationState,
  command: Extract<AnnotationCommand, { kind: "confirmScan" }>,
): Transition {
  const { changesetId, instances } = command;
  const scan = pendingScan(state, changesetId);
  const observed = new Set(command.opIds);
  if (
    scan.ops.length !== command.opIds.length ||
    scan.ops.some(({ id }) => !observed.has(id))
  )
    throw new AnnotationConflictError(
      "The AI suggestions changed. Refresh the image and review again.",
    );
  const edits = diffBoxes(scanProposal(state, scan.ops), instances);
  const asIs = scan.intact && edits.length === 0;
  const canvas = new Map(instances.map((box) => [box.id, box]));
  const settled = scan.ops.map((row) => {
    const delta = asIs ? row.delta : survivingDelta(row.delta, canvas);
    return [
      row.id,
      delta ? { status: "applied" as const, delta } : SUPERSEDED,
    ] as const;
  });
  const superseded = supersedeScans(state, (id) => id !== changesetId);
  return {
    revision: {
      instances,
      complete: true,
      ops: diffBoxes(headInstances(state), instances),
      source: "human",
      changesetId: asIs ? changesetId : null,
    },
    scans: new Map([...superseded.scans, [changesetId, "confirmed"]]),
    ops: new Map<string, OpSettlement>([
      ...superseded.ops,
      ...settled,
      ...supersedePatches(state, edits),
    ]),
  };
}

function rejectScan(
  state: ImageAnnotationState,
  changesetId: string,
): Transition {
  return {
    revision: null,
    scans: new Map([[changesetId, "rejected"]]),
    ops: new Map(
      pendingScan(state, changesetId).ops.map((row) => [
        row.id,
        { status: "rejected", reason: null },
      ]),
    ),
  };
}

function selectPatches(state: ImageAnnotationState, ids: readonly string[]) {
  const selected = new Set(ids);
  return state.ops.filter((row) => !row.fullScan && selected.has(row.id));
}

/** Applies what fits and leaves the rest pending. An explicit human choice may crowd an occupied site. */
function applyPatches(
  state: ImageAnnotationState,
  selected: readonly PendingOp[],
  mode: "protected" | "human",
  reclassify?: string,
): Transition {
  const { classes } = state;
  let instances = headInstances(state);
  const applied: { row: PendingOp; op: SemanticOp; delta: BoxDelta }[] = [];
  for (const row of selected) {
    const conflict = pendingConflict(
      row,
      headInstances(state),
      classes,
      state.ops,
    );
    if (conflict && !(mode === "human" && conflict === "site-occupied"))
      continue;
    if (locationFlag(row.op) && mode === "protected") continue;
    const op = reclassify ? reclassifyOperation(row.op, reclassify) : row.op;
    const delta = reclassify ? deltaFor(op, row.delta.before) : row.delta;
    if (!delta.after.every((box) => classes.includes(box.class))) continue;
    const result = applyDelta(instances, delta, mode);
    if ("conflict" in result) continue;
    if (op.type === "flag") {
      // Acknowledging a flag edits no box, so a later revert has nothing to protect.
      applied.push({ row, op, delta: { before: [], after: [] } });
      continue;
    }
    instances = result.instances;
    applied.push({ row, op, delta });
  }
  if (!applied.length) return NOTHING;
  const [changesetId, ...others] = new Set(
    applied.map(({ row }) => row.changesetId),
  );
  return {
    revision: {
      instances,
      complete: state.head?.complete ?? false,
      ops: applied.map(({ op }) => op),
      source: "human",
      changesetId: others.length ? null : changesetId!,
    },
    scans: new Map(),
    ops: new Map(
      applied.map(({ row, delta }) => [row.id, { status: "applied", delta }]),
    ),
  };
}

function adoptClear(state: ImageAnnotationState): Transition {
  const { head } = state;
  const certain = (row: PendingOp) =>
    !row.op.uncertain && row.op.type !== "flag";
  const [newest] = state.scans;
  if (!newest)
    return applyPatches(
      state,
      state.ops.filter((row) => !row.fullScan && certain(row)),
      "protected",
    );
  const { changesetId, baseRevisionId, intact, ops } = pendingScan(
    state,
    newest.changesetId,
  );
  const untouched =
    !head?.complete &&
    !head?.instances.length &&
    (head?.revisionId ?? null) === baseRevisionId;
  const instances =
    untouched &&
    intact &&
    ops.every(
      (row) =>
        certain(row) &&
        !pendingConflict(row, headInstances(state), state.classes, state.ops),
    )
      ? projectScan(
          [],
          ops.map((row) => row.delta),
          "human",
        )
      : null;
  return instances
    ? confirmScan(state, {
        kind: "confirmScan",
        changesetId,
        opIds: ops.map(({ id }) => id),
        instances,
      })
    : NOTHING;
}

function revertScan(
  state: ImageAnnotationState,
  command: Extract<AnnotationCommand, { kind: "revertScan" }>,
): Transition {
  const { before, changesetId, confirmedRevisionId, opIds } = command;
  if (state.head?.revisionId !== confirmedRevisionId) return NOTHING;
  return {
    revision: {
      ...before,
      ops: diffBoxes(state.head.instances, before.instances),
      source: "revert",
      changesetId,
    },
    scans: new Map([[changesetId, "reverted"]]),
    ops: new Map(opIds.map((id) => [id, { status: "reverted" }])),
  };
}

function revertPatches(
  state: ImageAnnotationState,
  command: Extract<AnnotationCommand, { kind: "revertPatches" }>,
): Transition {
  let instances = headInstances(state);
  const ops = new Map<string, OpSettlement>();
  let reverted = false;
  for (const { id, inverse } of command.ops) {
    const result = inverse && applyDelta(instances, inverse, "human");
    if (!result || "conflict" in result) {
      ops.set(id, { status: "revert-refused", reason: "later-edit" });
      continue;
    }
    instances = result.instances;
    reverted = true;
    ops.set(id, { status: "reverted" });
  }
  return {
    revision: reverted
      ? {
          instances,
          complete: state.head?.complete ?? false,
          ops: diffBoxes(headInstances(state), instances),
          source: "revert",
          changesetId: command.changesetId,
        }
      : null,
    scans: new Map(),
    ops,
  };
}

function transition(
  state: ImageAnnotationState,
  command: AnnotationCommand,
): Transition {
  switch (command.kind) {
    case "save":
      return save(state, command);
    case "confirmScan":
      return confirmScan(state, command);
    case "rejectScan":
      return rejectScan(state, command.changesetId);
    case "applySuggestions":
      return applyPatches(
        state,
        selectPatches(state, command.ids),
        command.scope === "focused" ? "human" : "protected",
        command.reclassify,
      );
    case "rejectSuggestions":
      return {
        ...NOTHING,
        ops: new Map(
          selectPatches(state, command.ids).map((row) => [
            row.id,
            { status: "rejected", reason: null },
          ]),
        ),
      };
    case "adoptClear":
      return adoptClear(state);
    case "restore":
    case "import": {
      const { instances } = command;
      const complete = command.kind === "import" || command.complete;
      const superseded = supersedeScans(state, () => complete);
      return {
        revision: {
          instances,
          complete,
          ops: diffBoxes(headInstances(state), instances),
          source: command.kind === "import" ? "import" : "revert",
          changesetId: null,
        },
        scans: new Map(superseded.scans),
        ops: new Map(superseded.ops),
      };
    }
    case "submitProposal": {
      const { changesetId } = command;
      const scan = state.scans.some((row) => row.changesetId === changesetId);
      const superseded = supersedeScans(
        state,
        (id) => scan && id !== changesetId,
      );
      return {
        revision: null,
        scans: new Map(superseded.scans),
        ops: new Map(superseded.ops),
      };
    }
    case "revertScan":
      return revertScan(state, command);
    case "revertPatches":
      return revertPatches(state, command);
  }
}

/**
 * Decides everything one command changes on one image, including the conflicts of the
 * operations it leaves pending.
 */
export function decideImageAnnotation(
  state: ImageAnnotationState,
  command: AnnotationCommand,
): AnnotationDecision {
  const next = transition(state, command);
  // Reverting a proposal restores boxes the image already held, whatever the model defines now.
  if (
    next.revision &&
    command.kind !== "revertScan" &&
    command.kind !== "revertPatches"
  )
    assertInstanceClasses(state.classes, next.revision.instances, "Annotation");
  const queue = state.ops.filter((row) => !next.ops.has(row.id));
  const instances = next.revision?.instances ?? headInstances(state);
  const conflicts = new Map<string, Conflict | null>();
  for (const row of queue) {
    const conflict = pendingConflict(row, instances, state.classes, queue);
    if (conflict !== row.conflict) conflicts.set(row.id, conflict);
  }
  return {
    ...next,
    conflicts,
    outcome: {
      remaining: queue.length,
      pendingIds: queue.map(({ id }) => id),
      hasPendingScan: state.scans.some(
        (row) => !next.scans.has(row.changesetId),
      ),
    },
  };
}
