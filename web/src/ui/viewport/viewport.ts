import type { ImageSize } from "../../domain/annotation/schema";

// Upper bound for manual zoom; fill scale takes precedence if larger (e.g. tiny images).
const MAX_SCALE = 40;

export interface Size {
  width: number;
  height: number;
}

export type ViewIntent =
  { kind: "fill" } | { kind: "manual"; scale: number; x: number; y: number };

export const FILL = { kind: "fill" } as const satisfies ViewIntent;

/** Resolved image transform in screen pixels relative to the frame's top-left corner. */
export interface View {
  scale: number;
  x: number;
  y: number;
  filled: boolean;
}

function fillScale(frame: Size, image: ImageSize): number {
  return Math.max(frame.width / image.width, frame.height / image.height);
}

export function scaleBounds(
  frame: Size,
  image: ImageSize,
): { min: number; max: number } {
  const min = fillScale(frame, image);
  return { min, max: Math.max(min, MAX_SCALE) };
}

function constrainedScale(
  requested: number,
  frame: Size,
  image: ImageSize,
): number {
  const { min, max } = scaleBounds(frame, image);
  return Math.max(min, Math.min(max, requested));
}

function clampOffset(requested: number, extent: number, frame: number): number {
  return Math.min(0, Math.max(frame - extent, requested));
}

function placement(
  intent: ViewIntent,
  frame: Size,
  image: ImageSize,
): { scale: number; x: number; y: number } {
  switch (intent.kind) {
    case "fill": {
      const scale = fillScale(frame, image);
      return {
        scale,
        x: (frame.width - image.width * scale) / 2,
        y: (frame.height - image.height * scale) / 2,
      };
    }
    case "manual":
      return {
        scale: constrainedScale(intent.scale, frame, image),
        x: intent.x,
        y: intent.y,
      };
  }
}

/** Resolves a ViewIntent while keeping the image covering the frame; unmeasured frames default to scale 1 at (0, 0). */
export function resolveView(
  intent: ViewIntent,
  frame: Size | null,
  image: ImageSize,
): View {
  if (!frame || frame.width === 0 || frame.height === 0) {
    return { scale: 1, x: 0, y: 0, filled: intent.kind === "fill" };
  }
  const { scale, x, y } = placement(intent, frame, image);
  return {
    scale,
    x: clampOffset(x, image.width * scale, frame.width),
    y: clampOffset(y, image.height * scale, frame.height),
    filled: intent.kind === "fill",
  };
}

export function pannedTo(view: View, x: number, y: number): ViewIntent {
  return { kind: "manual", scale: view.scale, x, y };
}

/** Zooms around `anchor` keeping the image pixel beneath it fixed; snaps back to FILL at or below fill scale. */
export function zoomedAbout(
  view: View,
  anchor: { x: number; y: number },
  scale: number,
  frame: Size,
  image: ImageSize,
): ViewIntent {
  if (scale <= fillScale(frame, image)) return FILL;
  scale = constrainedScale(scale, frame, image);
  const ratio = scale / view.scale;
  return {
    kind: "manual",
    scale,
    x: anchor.x - (anchor.x - view.x) * ratio,
    y: anchor.y - (anchor.y - view.y) * ratio,
  };
}

// Fraction of the frame's shorter side that a focused region spans.
const FOCUS_SPAN = 0.3;

export function focusedOn(
  region: { x: number; y: number; width: number; height: number },
  frame: Size,
  image: ImageSize,
): ViewIntent {
  const scale = constrainedScale(
    (Math.min(frame.width, frame.height) * FOCUS_SPAN) /
      Math.max(region.width, region.height, 1),
    frame,
    image,
  );
  return {
    kind: "manual",
    scale,
    x: frame.width / 2 - (region.x + region.width / 2) * scale,
    y: frame.height / 2 - (region.y + region.height / 2) * scale,
  };
}

/**
 * Frame- and resolution-independent view state: `zoom` is scale relative to fillScale,
 * and `(u, v)` is the normalized image coordinate [0..1] at the frame center.
 */
export type RelativeView =
  { kind: "fill" } | { kind: "manual"; zoom: number; u: number; v: number };

export function relativeView(
  view: View,
  frame: Size,
  image: ImageSize,
): RelativeView {
  if (view.filled) return FILL;
  return {
    kind: "manual",
    zoom: view.scale / fillScale(frame, image),
    u: (frame.width / 2 - view.x) / (image.width * view.scale),
    v: (frame.height / 2 - view.y) / (image.height * view.scale),
  };
}

export function placedView(
  relative: RelativeView,
  frame: Size | null,
  image: ImageSize,
): View {
  if (!frame || relative.kind === "fill") {
    return resolveView(FILL, frame, image);
  }
  const scale = fillScale(frame, image) * relative.zoom;
  return resolveView(
    {
      kind: "manual",
      scale,
      x: frame.width / 2 - relative.u * image.width * scale,
      y: frame.height / 2 - relative.v * image.height * scale,
    },
    frame,
    image,
  );
}
