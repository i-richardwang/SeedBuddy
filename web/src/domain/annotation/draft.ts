import { canonicalJson } from "../../lib/json/canonical";
import type { AnnotationInstance, ReviewSource } from "./schema";

export type DraftOrigin = ReviewSource | "pending";

interface DraftState {
  instances: AnnotationInstance[];
  origin: DraftOrigin | null;
}

export interface AnnotationDraft extends DraftState {
  past: DraftState[];
  future: DraftState[];
}

export type DraftAction =
  | { type: "replace"; instances: AnnotationInstance[] }
  | { type: "restart"; instances: AnnotationInstance[]; origin: DraftOrigin }
  | { type: "undo" }
  | { type: "redo" };

export function openDraft(start: DraftState): AnnotationDraft {
  return { ...start, past: [], future: [] };
}

function snapshot({ instances, origin }: DraftState): DraftState {
  return { instances, origin };
}

function commit(state: AnnotationDraft, next: DraftState): AnnotationDraft {
  if (canonicalJson(next) === canonicalJson(snapshot(state))) return state;
  return {
    ...state,
    ...next,
    past: [...state.past, snapshot(state)],
    future: [],
  };
}

export function reduceDraft(
  state: AnnotationDraft,
  action: DraftAction,
): AnnotationDraft {
  switch (action.type) {
    case "replace":
      return commit(state, {
        instances: action.instances,
        origin: state.origin,
      });
    case "restart":
      return commit(state, {
        instances: action.instances,
        origin: action.origin,
      });
    case "undo": {
      const previous = state.past.at(-1);
      return previous
        ? {
            ...state,
            ...previous,
            past: state.past.slice(0, -1),
            future: [...state.future, snapshot(state)],
          }
        : state;
    }
    case "redo": {
      const next = state.future.at(-1);
      return next
        ? {
            ...state,
            ...next,
            past: [...state.past, snapshot(state)],
            future: state.future.slice(0, -1),
          }
        : state;
    }
  }
}
