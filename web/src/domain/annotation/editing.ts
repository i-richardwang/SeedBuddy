import { canonicalJson } from "../../lib/json/canonical";
import {
  type AnnotationDraft,
  type DraftAction,
  type DraftOrigin,
  openDraft,
  reduceDraft,
} from "./draft";
import type { Review } from "./readings";
import type { AnnotationInstance } from "./schema";

/** What a canvas starts from: a stored revision, or the pending scan drawn over it. */
export interface Opening {
  key: string;
  origin: DraftOrigin | null;
  revisionId: string | null;
  scan: { changesetId: string; opIds: string[] } | null;
  instances: AnnotationInstance[];
}

function opening(start: Omit<Opening, "key">): Opening {
  return { key: canonicalJson(start), ...start };
}

export function openingOf(review: Review): Opening {
  const { pendingScan, annotation, revisionId } = review;
  return opening({
    origin: pendingScan ? "pending" : annotation ? "review" : null,
    revisionId,
    scan: pendingScan && {
      changesetId: pendingScan.changesetId,
      opIds: review.pendingAi
        .filter((row) => row.changesetId === pendingScan.changesetId)
        .map(({ id }) => id),
    },
    instances: pendingScan?.instances ?? annotation?.instances ?? [],
  });
}

interface OpenDraft {
  opening: Opening;
  boxes: AnnotationDraft;
  /** What the save in flight asks for. */
  confirming: boolean;
  /** The server refused to store the draft over a newer revision. */
  refused: boolean;
}

/**
 * Only the reviewer's own work is state. Without a draft the canvas shows what the server
 * serves, so a refresh needs no synchronization.
 */
export interface EditingState {
  draft: OpenDraft | null;
  /** The stored result of a save, standing in for the reading it was made on until the next one arrives. */
  stored: { over: string; opening: Opening } | null;
  selectedId: string | null;
  activeClass: string;
}

export type EditingAction =
  | { type: "change"; served: Opening; change: DraftAction }
  | { type: "submit"; served: Opening; confirming: boolean }
  | { type: "failed" }
  | { type: "refused" }
  | {
      type: "stored";
      served: Opening;
      revisionId: string;
      instances: AnnotationInstance[];
    }
  | { type: "discard" }
  | { type: "select"; id: string | null }
  | { type: "activeClass"; name: string };

export function startEditing(activeClass: string): EditingState {
  return { draft: null, stored: null, selectedId: null, activeClass };
}

const edited = ({ boxes }: OpenDraft) => boxes.past.length > 0;

function currentOpening({ stored }: EditingState, served: Opening): Opening {
  return stored?.over === served.key ? stored.opening : served;
}

/** The draft in progress, or a fresh one. An unedited draft yields to a newer reading. */
function currentDraft(state: EditingState, served: Opening): OpenDraft {
  const { draft } = state;
  const current = currentOpening(state, served);
  if (
    draft &&
    (draft.boxes.saving || edited(draft) || draft.opening.key === current.key)
  )
    return draft;
  return {
    opening: current,
    boxes: openDraft({
      instances: current.instances,
      origin: current.origin,
    }),
    confirming: false,
    refused: false,
  };
}

export function reduceEditing(
  state: EditingState,
  action: EditingAction,
): EditingState {
  switch (action.type) {
    case "change": {
      const draft = currentDraft(state, action.served);
      const boxes = reduceDraft(draft.boxes, action.change);
      if (boxes === draft.boxes) return state;
      return {
        ...state,
        selectedId: action.change.type === "restart" ? null : state.selectedId,
        draft: { ...draft, boxes },
      };
    }
    case "submit": {
      const draft = currentDraft(state, action.served);
      return {
        ...state,
        draft: {
          ...draft,
          boxes: reduceDraft(draft.boxes, { type: "submit" }),
          confirming: action.confirming,
        },
      };
    }
    case "failed":
    case "refused":
      if (!state.draft) return state;
      return {
        ...state,
        draft: {
          ...state.draft,
          boxes: reduceDraft(state.draft.boxes, { type: "failed" }),
          refused: action.type === "refused",
        },
      };
    case "stored":
      return {
        ...state,
        draft: null,
        selectedId: null,
        stored: {
          over: action.served.key,
          opening: opening({
            origin: "review",
            revisionId: action.revisionId,
            scan: null,
            instances: action.instances,
          }),
        },
      };
    case "discard":
      return { ...state, draft: null, selectedId: null };
    case "select":
      return { ...state, selectedId: action.id };
    case "activeClass":
      return { ...state, activeClass: action.name };
  }
}

/** The server moved on beneath an edited draft, so storing it would be refused. */
function outdated({ opening, boxes }: OpenDraft, current: Opening): boolean {
  return (
    opening.revisionId !== current.revisionId ||
    (boxes.origin === "pending" &&
      canonicalJson(opening.scan) !== canonicalJson(current.scan))
  );
}

export function projectEditing(state: EditingState, served: Opening) {
  const draft = currentDraft(state, served);
  const { boxes } = draft;
  const dirty = edited(draft);
  return {
    instances: boxes.instances,
    origin: boxes.origin,
    /** The scan this canvas would settle; loading another reading leaves it behind. */
    scan: boxes.origin === "pending" ? draft.opening.scan : null,
    expectedRevisionId: draft.opening.revisionId,
    dirty,
    saving: boxes.saving
      ? draft.confirming
        ? ("confirm" as const)
        : ("draft" as const)
      : null,
    conflicted:
      draft.refused ||
      (dirty &&
        !boxes.saving &&
        outdated(draft, currentOpening(state, served))),
    canUndo: dirty,
    canRedo: boxes.future.length > 0,
    selected:
      boxes.instances.find((box) => box.id === state.selectedId) ?? null,
    activeClass: state.activeClass,
  };
}
