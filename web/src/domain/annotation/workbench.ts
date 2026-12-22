import type { DishCircle } from "../images/coverage";
import type { AnnotationInstance } from "./schema";

/** A place the viewport was brought to. `count` tells repeated visits apart. */
interface Visit {
  id: string;
  count: number;
}

export interface RevisionPreview {
  id: string;
  instances: AnnotationInstance[];
}

/** `before` holds the view of the boxes as they were before the AI change. */
type OnCanvas =
  | { kind: "canvas"; visit: Visit | null; before: boolean }
  | { kind: "suggestion"; visit: Visit; before: boolean };
type OnDish = { kind: "dish"; circle: DishCircle; under: OnCanvas };
type InHistory = {
  kind: "history";
  preview: RevisionPreview | null;
  under: OnCanvas | OnDish;
};

/** What the reviewer has open. A tool keeps what it covers, so leaving it returns there. */
export type WorkbenchState = OnCanvas | OnDish | InHistory;

export type WorkbenchAction =
  | { type: "visitCheck"; id: string }
  | { type: "focusSuggestion"; id: string }
  | { type: "leaveVisit" }
  | { type: "before"; held: boolean }
  | { type: "frameDish"; circle: DishCircle }
  | { type: "endFraming" }
  | { type: "openHistory" }
  | { type: "preview"; preview: RevisionPreview | null }
  | { type: "closeHistory" };

export const OPEN_CANVAS: WorkbenchState = {
  kind: "canvas",
  visit: null,
  before: false,
};

function canvasBeneath(state: WorkbenchState): OnCanvas {
  switch (state.kind) {
    case "history":
      return canvasBeneath(state.under);
    case "dish":
      return state.under;
    default:
      return state;
  }
}

function overCanvas(state: OnCanvas | OnDish, canvas: OnCanvas) {
  return state.kind === "dish" ? { ...state, under: canvas } : canvas;
}

/** Replaces the canvas and keeps the tools open above it. */
function withCanvas(state: WorkbenchState, canvas: OnCanvas): WorkbenchState {
  return state.kind === "history"
    ? { ...state, under: overCanvas(state.under, canvas) }
    : overCanvas(state, canvas);
}

export function reduceWorkbench(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState {
  const canvas = canvasBeneath(state);
  switch (action.type) {
    case "visitCheck":
    case "focusSuggestion":
      return withCanvas(state, {
        kind: action.type === "visitCheck" ? "canvas" : "suggestion",
        visit: { id: action.id, count: (canvas.visit?.count ?? 0) + 1 },
        before: false,
      });
    case "leaveVisit":
      return withCanvas(state, { kind: "canvas", visit: null, before: false });
    case "before":
      return state === canvas && canvas.before !== action.held
        ? { ...canvas, before: action.held }
        : state;
    case "frameDish":
      if (state.kind === "history") return state;
      return {
        kind: "dish",
        circle: action.circle,
        under: { ...canvas, before: false },
      };
    case "endFraming":
      if (state.kind === "history") return { ...state, under: canvas };
      return canvas;
    case "openHistory":
      if (state.kind === "history") return state;
      return {
        kind: "history",
        preview: null,
        under: overCanvas(state, { ...canvas, before: false }),
      };
    case "preview":
      return state.kind === "history"
        ? { ...state, preview: action.preview }
        : state;
    case "closeHistory":
      return state.kind === "history" ? state.under : state;
  }
}

/** The one thing the canvas is doing. */
export type WorkbenchMode =
  | { kind: "browse" }
  | { kind: "edit" }
  /** The canonical boxes instead of the redraw that would replace them. */
  | { kind: "compare" }
  /** `before` hides the suggestion to show the boxes it would change. */
  | { kind: "suggestion"; before: boolean }
  | { kind: "dish" }
  | { kind: "history" }
  | { kind: "preview"; preview: RevisionPreview };

/** Everything the workbench learns from the server, the draft and the lock. */
export interface WorkbenchFacts {
  locked: boolean;
  /** A decision or save is in flight. */
  busy: boolean;
  conflicted: boolean;
  dirty: boolean;
  /** The image has a whole-image confirmation. */
  confirmed: boolean;
  scan: { initial: boolean; instances: AnnotationInstance[] | null } | null;
  /** The canvas shows the pending scan rather than another reading. */
  scanOnCanvas: boolean;
  /** Pending suggestions that are judged one by one. */
  suggestionIds: readonly string[];
}

export type WorkbenchNotice =
  "conflict" | "scanConflict" | "preview" | "redraw";

const isRedraw = ({ scan, scanOnCanvas }: WorkbenchFacts) =>
  scanOnCanvas && scan !== null && !scan.initial;

function resolveMode(
  state: WorkbenchState,
  facts: WorkbenchFacts,
  focusedId: string | null,
): WorkbenchMode {
  switch (state.kind) {
    case "history":
      return state.preview
        ? { kind: "preview", preview: state.preview }
        : { kind: "history" };
    case "dish":
      return { kind: "dish" };
    default:
      if (focusedId) return { kind: "suggestion", before: state.before };
      if (state.before && isRedraw(facts)) return { kind: "compare" };
      return { kind: facts.locked ? "browse" : "edit" };
  }
}

/** The unsaved framing, also while the history covers it. */
function framedCircle(state: WorkbenchState): DishCircle | null {
  if (state.kind === "history") return framedCircle(state.under);
  return state.kind === "dish" ? state.circle : null;
}

/** Derives what the workbench shows and accepts. Nothing here is stored. */
export function projectWorkbench(state: WorkbenchState, facts: WorkbenchFacts) {
  const { scan, dirty } = facts;
  const canvas = canvasBeneath(state);
  const focusedId =
    canvas.kind === "suggestion" &&
    !scan &&
    facts.suggestionIds.includes(canvas.visit.id)
      ? canvas.visit.id
      : null;
  const mode = resolveMode(state, facts, focusedId);
  const interactive =
    mode.kind === "browse" ||
    mode.kind === "edit" ||
    mode.kind === "suggestion";
  const toolbar = interactive || mode.kind === "compare";
  const comparable = toolbar && isRedraw(facts);
  const editable = interactive && !facts.locked && !facts.busy;
  const ready = interactive && !facts.busy && !facts.conflicted;
  const scanConflicts = facts.scanOnCanvas && scan?.instances === null;
  const needsConfirm = !facts.confirmed || facts.scanOnCanvas;
  const pending = scan !== null || facts.suggestionIds.length > 0;
  const notice: WorkbenchNotice | null = facts.conflicted
    ? "conflict"
    : scanConflicts
      ? "scanConflict"
      : mode.kind === "preview"
        ? "preview"
        : comparable
          ? "redraw"
          : null;
  return {
    mode,
    visit: canvas.visit,
    /** The suggestion under review, also while a tool covers it. */
    focusedId,
    circle: framedCircle(state),
    toolbar,
    /** The redraw can be held against the canonical boxes. */
    comparable,
    /** Editing shortcuts act on the draft. */
    editable,
    /** Pointer gestures draw and move boxes. */
    drawable: editable && !(mode.kind === "suggestion" && mode.before),
    /** The dish framing can be changed. */
    framable: !facts.busy && !facts.conflicted && state.kind !== "history",
    /** Suggestions and the image as a whole can be decided. */
    ready,
    notice,
    commit: {
      /** The next step the workbench offers; `null` leaves it to the suggestions. */
      next: needsConfirm
        ? ("confirm" as const)
        : dirty
          ? ("save" as const)
          : pending
            ? null
            : ("advance" as const),
      enabled: ready && !scanConflicts,
      /** There is something to store. */
      storable: needsConfirm || dirty,
      /** A draft can be kept apart from the confirmation. */
      draftable: needsConfirm && (dirty || facts.scanOnCanvas),
      scanRejectable: scan !== null && !scanConflicts,
    },
  };
}

export type WorkbenchView = ReturnType<typeof projectWorkbench>;
