import type { ImageSize } from "../../domain/annotation/schema";
import type { DishCircle } from "../../domain/images/coverage";

// Upper bound for manual zoom; fill scale takes precedence if larger (e.g. tiny images).
const MAX_SCALE = 40;
// The bound around a circle is relative to it, so images taken from different distances share it.
const MAX_CIRCLE_ZOOM = 40;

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

/**
 * What a view shows: an image covering its frame, or a circle in it that the frame fits around. Relative views of two
 * images framed by their circles meet at the same place of both, even beyond the edge of one.
 */
export interface Subject extends ImageSize {
  circle?: DishCircle | null;
}

/** The part of the image that relative coordinates span. */
function span({ width, height, circle }: Subject) {
  return circle
    ? {
        x: circle.x - circle.radius,
        y: circle.y - circle.radius,
        width: circle.radius * 2,
        height: circle.radius * 2,
      }
    : { x: 0, y: 0, width, height };
}

function fillScale(frame: Size, image: Subject): number {
  const { width, height } = span(image);
  const [across, down] = [frame.width / width, frame.height / height];
  return image.circle ? Math.min(across, down) : Math.max(across, down);
}

export function scaleBounds(
  frame: Size,
  image: Subject,
): { min: number; max: number } {
  const min = fillScale(frame, image);
  return {
    min,
    max: image.circle ? min * MAX_CIRCLE_ZOOM : Math.max(min, MAX_SCALE),
  };
}

function constrainedScale(
  requested: number,
  frame: Size,
  image: Subject,
): number {
  const { min, max } = scaleBounds(frame, image);
  return Math.max(min, Math.min(max, requested));
}

function clampedOffset(
  { x, y }: { x: number; y: number },
  scale: number,
  frame: Size,
  image: Subject,
): { x: number; y: number } {
  const area = span(image);
  const clamp = (
    requested: number,
    start: number,
    extent: number,
    side: number,
  ) => {
    // Around a circle the center of the frame stays on it. A whole image keeps covering the frame.
    const inset = image.circle ? side / 2 : 0;
    const last = inset - start * scale;
    const first = side - inset - (start + extent) * scale;
    return Math.min(last, Math.max(first, requested));
  };
  return {
    x: clamp(x, area.x, area.width, frame.width),
    y: clamp(y, area.y, area.height, frame.height),
  };
}

function placement(
  intent: ViewIntent,
  frame: Size,
  image: Subject,
): { scale: number; x: number; y: number } {
  switch (intent.kind) {
    case "fill": {
      return centeredOn(
        { u: 0.5, v: 0.5 },
        fillScale(frame, image),
        frame,
        image,
      );
    }
    case "manual":
      return {
        scale: constrainedScale(intent.scale, frame, image),
        x: intent.x,
        y: intent.y,
      };
  }
}

/** Puts a place of the image, in relative coordinates, at the center of the frame. */
function centeredOn(
  { u, v }: { u: number; v: number },
  scale: number,
  frame: Size,
  image: Subject,
): { scale: number; x: number; y: number } {
  const area = span(image);
  return {
    scale,
    x: frame.width / 2 - (area.x + u * area.width) * scale,
    y: frame.height / 2 - (area.y + v * area.height) * scale,
  };
}

/** Resolves a ViewIntent while keeping the subject in the frame; unmeasured frames default to scale 1 at (0, 0). */
export function resolveView(
  intent: ViewIntent,
  frame: Size | null,
  image: Subject,
): View {
  if (!frame || frame.width === 0 || frame.height === 0) {
    return { scale: 1, x: 0, y: 0, filled: intent.kind === "fill" };
  }
  const { scale, x, y } = placement(intent, frame, image);
  return {
    scale,
    ...clampedOffset({ x, y }, scale, frame, image),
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
  image: Subject,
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
  image: Subject,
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
 * and `(u, v)` is the coordinate at the frame center, normalized [0..1] over the image or its circle.
 */
export type RelativeView =
  { kind: "fill" } | { kind: "manual"; zoom: number; u: number; v: number };

export function relativeView(
  view: View,
  frame: Size,
  image: Subject,
): RelativeView {
  if (view.filled) return FILL;
  const area = span(image);
  return {
    kind: "manual",
    zoom: view.scale / fillScale(frame, image),
    u: ((frame.width / 2 - view.x) / view.scale - area.x) / area.width,
    v: ((frame.height / 2 - view.y) / view.scale - area.y) / area.height,
  };
}

export function placedView(
  relative: RelativeView,
  frame: Size | null,
  image: Subject,
): View {
  if (!frame || relative.kind === "fill") {
    return resolveView(FILL, frame, image);
  }
  return resolveView(
    {
      kind: "manual",
      ...centeredOn(
        relative,
        fillScale(frame, image) * relative.zoom,
        frame,
        image,
      ),
    },
    frame,
    image,
  );
}
