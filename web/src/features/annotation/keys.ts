import { useEffect, useEffectEvent, useState } from "react";

import { MAX_CLASSES } from "../../domain/models/classes";
import { classForShortcut } from "./class-keys";

const KEY_OWNERS =
  "[role='listbox'], [role='menu'], [role='dialog'], [role='alertdialog']";

export function isOwnedKey(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable ||
      target.closest(KEY_OWNERS) !== null)
  );
}

// Interactive controls that handle Enter and arrow keys natively while focused.
const KEY_HANDLERS = "button, a[href], input, select, textarea, [role]";

export function useWorkbenchKeys(
  bindings: Partial<Record<WorkbenchKey, () => unknown>>,
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey
    ) {
      return;
    }
    if (
      event.target instanceof HTMLElement &&
      event.target.closest(KEY_HANDLERS)
    ) {
      return;
    }
    const action = bindings[event.key as WorkbenchKey];
    if (!action) return;
    event.preventDefault();
    action();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}

// Always suppress the browser Save dialog on Mod+S, even when there is nothing to save.
export function useSaveKey(save: (() => unknown) | undefined) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key.toLowerCase() !== "s" || isOwnedKey(event.target)) return;
    event.preventDefault();
    if (!event.repeat) save?.();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
}

export function useReviewKeys(handlers: {
  accept?: () => unknown;
  reject?: () => unknown;
  close?: () => unknown;
  previous?: () => unknown;
  next?: () => unknown;
  classCount?: number;
  reclassify?: (index: number) => unknown;
  before?: (down: boolean) => unknown;
}) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      isOwnedKey(event.target)
    )
      return;
    if (event.key.toLowerCase() === "v" && handlers.before) {
      event.preventDefault();
      handlers.before(true);
      return;
    }
    if (event.repeat) return;
    if (event.key === "Escape" && handlers.close) {
      event.preventDefault();
      handlers.close();
      return;
    }
    const focusedControl =
      event.target instanceof HTMLElement && event.target.closest(KEY_HANDLERS);
    const action =
      event.key === "Enter" &&
      (!focusedControl || focusedControl.hasAttribute("data-ai-suggestion"))
        ? handlers.accept
        : event.key === "Backspace" || event.key === "Delete"
          ? handlers.reject
          : event.key === "["
            ? handlers.previous
            : event.key === "]"
              ? handlers.next
              : /^[1-9]$/.test(event.key) &&
                  Number(event.key) <=
                    Math.min(MAX_CLASSES, handlers.classCount ?? 0) &&
                  handlers.reclassify
                ? () => handlers.reclassify?.(Number(event.key) - 1)
                : undefined;
    if (!action) return;
    event.preventDefault();
    action();
  });
  const onKeyUp = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "v") handlers.before?.(false);
  });
  const onBlur = useEffectEvent(() => handlers.before?.(false));
  useEffect(() => {
    const down = (event: KeyboardEvent) => onKeyDown(event);
    const up = (event: KeyboardEvent) => onKeyUp(event);
    const blur = () => onBlur();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);
}

/** Editing shortcuts. Returns whether Space is held to pan. */
export function useEditKeys(
  enabled: boolean,
  handlers: {
    undo: () => void;
    redo: () => void;
    /** Absent while a suggestion under review owns these keys. */
    box?: {
      classes: readonly string[];
      reclassify: (name: string) => void;
      remove: () => void;
      deselect: () => void;
    };
  },
): boolean {
  const [panning, setPanning] = useState(false);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (isOwnedKey(event.target) || event.altKey) return;
    if (event.metaKey || event.ctrlKey) {
      if (event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      (event.shiftKey ? handlers.redo : handlers.undo)();
      return;
    }
    if (event.key === " ") {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(KEY_HANDLERS)
      )
        return;
      event.preventDefault();
      setPanning(true);
      return;
    }
    const { box } = handlers;
    if (!box) return;
    if (event.key === "Escape") {
      box.deselect();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      box.remove();
      return;
    }
    const name = classForShortcut(box.classes, event.key);
    if (name) box.reclassify(name);
  });
  useEffect(() => {
    if (!enabled) return;
    const down = (event: KeyboardEvent) => onKeyDown(event);
    const release = () => setPanning(false);
    const up = (event: KeyboardEvent) => {
      if (event.key === " ") release();
    };
    const onVisibility = () => {
      if (document.hidden) release();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      release();
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled]);
  return panning;
}

export const PEEK_KEY = "h";

export function usePeekKey(): boolean {
  const [peeking, setPeeking] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      if (event.key.toLowerCase() !== PEEK_KEY || isOwnedKey(event.target)) {
        return;
      }
      event.preventDefault();
      setPeeking(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === PEEK_KEY) setPeeking(false);
    };
    const release = () => setPeeking(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
    };
  }, []);
  return peeking;
}

type WorkbenchKey =
  "Enter" | "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "c";
