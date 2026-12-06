import type { Transition } from "motion/react";

import { prefersReducedMotion } from "./mediaQuery";

type Easing = [number, number, number, number];

type DurationToken =
  | "--duration-backdrop"
  | "--duration-drawer-enter"
  | "--duration-drawer-exit"
  | "--duration-modal-enter"
  | "--duration-modal-exit"
  | "--duration-panel-fold";

type EaseToken = "--ease-accelerate" | "--ease-soft";

const tokens = new Map<string, string>();

// Cache resolved CSS tokens to avoid style recalculation during render; skip empty reads before styles load.
function read(token: DurationToken | EaseToken): string {
  const kept = tokens.get(token);
  if (kept !== undefined) return kept;
  if (typeof document === "undefined") return "";
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue(token)
    .trim();
  if (value) tokens.set(token, value);
  return value;
}

function durationMs(token: DurationToken): number | undefined {
  const ms = Number.parseFloat(read(token));
  return Number.isFinite(ms) ? ms : undefined;
}

function seconds(token: DurationToken): number | undefined {
  const ms = durationMs(token);
  return ms === undefined ? undefined : ms / 1000;
}

function easeOf(token: EaseToken): Easing | undefined {
  const points = /^cubic-bezier\(([^)]+)\)$/
    .exec(read(token))?.[1]
    ?.split(",")
    .map(Number);
  return points?.length === 4 && points.every(Number.isFinite)
    ? (points as Easing)
    : undefined;
}

const INSTANT: Transition = { duration: 0 };

const honor = (transition: Transition): Transition =>
  prefersReducedMotion.matches() ? INSTANT : transition;

const PANEL_DURATION = {
  drawer: { enter: "--duration-drawer-enter", exit: "--duration-drawer-exit" },
  modal: { enter: "--duration-modal-enter", exit: "--duration-modal-exit" },
} as const;

const PHASE_EASE = { enter: "--ease-soft", exit: "--ease-accelerate" } as const;

export const panelTransition = (
  component: keyof typeof PANEL_DURATION,
  phase: "enter" | "exit",
): Transition =>
  honor({
    duration: seconds(PANEL_DURATION[component][phase]),
    ease: easeOf(PHASE_EASE[phase]),
  });

export const foldTransition = (): Transition =>
  honor({
    duration: seconds("--duration-panel-fold"),
    ease: easeOf("--ease-soft"),
  });

export const backdropTransition = (): Transition =>
  honor({
    duration: seconds("--duration-backdrop"),
    ease: easeOf("--ease-soft"),
  });

export const springTransition = (spring: {
  damping: number;
  mass?: number;
  stiffness: number;
}): Transition => honor({ ...spring, type: "spring" });
