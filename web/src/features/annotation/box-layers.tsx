import { useState } from "react";

import { flagRegion } from "../../domain/annotation/changesets";
import {
  initialBoxSide,
  instanceFromBox,
} from "../../domain/annotation/detection";
import {
  boxAround,
  clipToImage,
  HANDLES,
  type Handle,
  handlePositions,
  moveBox,
  type Point,
  resizeBox,
  sameBox,
} from "../../domain/annotation/geometry";
import type { PendingSuggestion } from "../../domain/annotation/readings";
import type {
  AnnotationInstance,
  ImageSize,
} from "../../domain/annotation/schema";
import type { ImageRectangle } from "../../domain/images/geometry";
import { classColor } from "../../domain/models/classes";
import { usePanGesture, useViewport } from "../../ui/viewport/ImageViewport";
import { nextClass } from "./class-keys";
import { CANVAS_COLORS } from "./colors";
import type { LayerKey } from "./layers";

const GRIP_SCREEN_SIZE = 6;
const EDGE_GRAB_SCREEN_WIDTH = 8;
const LINE_WIDTH = 1;

const HANDLE_CURSORS: Record<Handle, string> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
};

function isHandle(value: string | null): value is Handle {
  return HANDLES.some((handle) => handle === value);
}

// Use crispEdges so strokes snap to device pixels rather than anti-aliasing across pixels.
function Layer({
  image,
  children,
  ...handlers
}: React.SVGProps<SVGSVGElement> & { image: ImageSize }) {
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${image.width} ${image.height}`}
      className="absolute inset-0 h-full w-full overflow-visible"
      shapeRendering="crispEdges"
      {...handlers}
    >
      {children}
    </svg>
  );
}

// Expand by half the stroke width so the border sits outside the box without occluding interior pixels.
function outside(box: ImageRectangle, line: number): ImageRectangle {
  return {
    x: box.x - line / 2,
    y: box.y - line / 2,
    width: box.width + line,
    height: box.height + line,
  };
}

const CORNERS = ["nw", "ne", "se", "sw"] as const satisfies readonly Handle[];
const EDGES = ["n", "e", "s", "w"] as const satisfies readonly Handle[];

type Corner = (typeof CORNERS)[number];

const EDGE_ENDS: Record<(typeof EDGES)[number], readonly [Corner, Corner]> = {
  n: ["nw", "ne"],
  e: ["ne", "se"],
  s: ["sw", "se"],
  w: ["nw", "sw"],
};

function Box({
  box,
  color,
  ordinal,
  selected = false,
  grips = false,
  cursor,
}: {
  box: ImageRectangle;
  color: string;
  ordinal?: number;
  selected?: boolean;
  grips?: boolean;
  cursor?: string;
}) {
  const { scale, devicePixel } = useViewport();
  const width = selected ? LINE_WIDTH + devicePixel : LINE_WIDTH;
  const drawn = outside(box, width / scale);
  const corners = handlePositions(drawn);
  const grip = GRIP_SCREEN_SIZE / scale;
  return (
    <>
      <rect
        x={drawn.x}
        y={drawn.y}
        width={drawn.width}
        height={drawn.height}
        fill="transparent"
        stroke={color}
        strokeWidth={width}
        vectorEffect="non-scaling-stroke"
        style={{ cursor }}
      />
      {ordinal !== undefined ? (
        <text
          x={drawn.y < 16 / scale ? drawn.x + 3 / scale : drawn.x}
          y={drawn.y < 16 / scale ? drawn.y + 13 / scale : drawn.y - 3 / scale}
          fontSize={12 / scale}
          fontWeight={600}
          fill={color}
          stroke="var(--color-spotlight)"
          strokeWidth={3 / scale}
          strokeLinejoin="round"
          paintOrder="stroke"
          pointerEvents="none"
        >
          {ordinal}
        </text>
      ) : null}
      {grips
        ? EDGES.map((edge) => {
            const [from, to] = EDGE_ENDS[edge];
            return (
              <line
                key={edge}
                data-handle={edge}
                x1={corners[from].x}
                y1={corners[from].y}
                x2={corners[to].x}
                y2={corners[to].y}
                stroke="transparent"
                strokeWidth={EDGE_GRAB_SCREEN_WIDTH}
                vectorEffect="non-scaling-stroke"
                pointerEvents="stroke"
                style={{ cursor: HANDLE_CURSORS[edge] }}
              />
            );
          })
        : null}
      {grips
        ? CORNERS.map((corner) => (
            <rect
              key={corner}
              data-handle={corner}
              x={corners[corner].x - grip / 2}
              y={corners[corner].y - grip / 2}
              width={grip}
              height={grip}
              fill={CANVAS_COLORS.handle}
              stroke={color}
              strokeWidth={width}
              vectorEffect="non-scaling-stroke"
              style={{ cursor: HANDLE_CURSORS[corner] }}
            />
          ))
        : null}
    </>
  );
}

export function ChecksLayer({
  image,
  checks,
  layers,
}: {
  image: ImageSize;
  checks: { id: string; bbox: ImageRectangle }[];
  layers: ReadonlySet<LayerKey>;
}) {
  const { scale } = useViewport();
  if (!layers.has("checks") || checks.length === 0) return null;
  const gap = 3 / scale;
  return (
    <Layer image={image} pointerEvents="none">
      {checks.map(({ id, bbox }) => (
        <rect
          key={id}
          x={bbox.x - gap}
          y={bbox.y - gap}
          width={bbox.width + 2 * gap}
          height={bbox.height + 2 * gap}
          fill="none"
          stroke={CANVAS_COLORS.check}
          strokeWidth={LINE_WIDTH}
          strokeDasharray="4 3"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </Layer>
  );
}

type BoxGesture =
  | {
      kind: "create";
      pointerId: number;
      start: Point;
      box: ImageRectangle | null;
    }
  | {
      kind: "move";
      pointerId: number;
      id: string;
      start: Point;
      box: ImageRectangle;
      // True if already selected on pointerdown; a click without dragging cycles its class.
      wasSelected: boolean;
    }
  | {
      kind: "resize";
      pointerId: number;
      id: string;
      handle: Handle;
      start: Point;
      box: ImageRectangle;
    };

export function EditableBoxLayer({
  image,
  classes,
  instances,
  layers,
  panning,
  muted = false,
  hiddenIds,
  highlightedIds,
  activeClass,
  selectedId,
  onSelect,
  onClassChange,
  onInstancesChange,
}: {
  image: ImageSize;
  classes: readonly string[];
  instances: AnnotationInstance[];
  layers: ReadonlySet<LayerKey>;
  panning: boolean;
  muted?: boolean;
  hiddenIds?: ReadonlySet<string>;
  highlightedIds?: ReadonlySet<string>;
  activeClass: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onClassChange: (name: string) => void;
  onInstancesChange: (instances: AnnotationInstance[]) => void;
}) {
  const viewport = useViewport();
  const [gesture, setGesture] = useState<BoxGesture | null>(null);
  const shown = layers.has("boxes");
  const editable = shown && !panning;
  if (!editable && gesture) setGesture(null);

  const placement = (start: Point, end: Point) => {
    const dx = end.x - start.x,
      dy = end.y - start.y;
    if (Math.hypot(dx, dy) * viewport.scale <= 4)
      return boxAround(start, initialBoxSide(instances, image), image);
    return clipToImage(
      {
        x: Math.min(start.x, end.x),
        y: Math.min(start.y, end.y),
        width: Math.abs(dx),
        height: Math.abs(dy),
      },
      image,
    );
  };
  const pan = usePanGesture(viewport);

  const onPointerDown = (event: React.PointerEvent) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (!editable) {
      pan.onPointerDown(event);
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const handleValue = target?.getAttribute("data-handle") ?? null;
    const handle = isHandle(handleValue) ? handleValue : null;
    const id =
      target?.closest("[data-instance-id]")?.getAttribute("data-instance-id") ??
      null;
    const instance = instances.find((item) => item.id === id);
    if (!instance) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setGesture({
        kind: "create",
        pointerId: event.pointerId,
        start: viewport.toImagePoint(event),
        box: null,
      });
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = viewport.toImagePoint(event);
    if (handle) {
      setGesture({
        kind: "resize",
        pointerId: event.pointerId,
        id: instance.id,
        handle,
        start,
        box: instance.bbox,
      });
      return;
    }
    onSelect(instance.id);
    setGesture({
      kind: "move",
      pointerId: event.pointerId,
      id: instance.id,
      start,
      box: instance.bbox,
      wasSelected: instance.id === selectedId,
    });
  };

  const onPointerMove = (event: React.PointerEvent) => {
    if (!gesture) {
      pan.onPointerMove(event);
      return;
    }
    if (gesture.pointerId !== event.pointerId) return;
    if (!editable) {
      setGesture(null);
      return;
    }
    const point = viewport.toImagePoint(event);
    if (gesture.kind === "create") {
      setGesture({ ...gesture, box: placement(gesture.start, point) });
      return;
    }
    const delta = {
      x: point.x - gesture.start.x,
      y: point.y - gesture.start.y,
    };
    const box = instances.find((item) => item.id === gesture.id)?.bbox;
    if (!box) return;
    setGesture(
      gesture.kind === "move"
        ? { ...gesture, box: moveBox(box, delta, image) }
        : { ...gesture, box: resizeBox(box, gesture.handle, delta, image) },
    );
  };

  const onPointerUp = (event: React.PointerEvent) => {
    if (!gesture) {
      pan.onPointerUp(event);
      return;
    }
    if (gesture.pointerId !== event.pointerId) return;
    setGesture(null);
    if (!editable) return;
    if (gesture.kind === "create") {
      const box = placement(gesture.start, viewport.toImagePoint(event));
      if (box) {
        const instance = instanceFromBox(activeClass, box);
        onInstancesChange([...instances, instance]);
        onSelect(instance.id);
      }
      return;
    }
    const instance = instances.find((item) => item.id === gesture.id);
    if (!instance) return;
    if (sameBox(instance.bbox, gesture.box)) {
      if (gesture.kind === "move" && gesture.wasSelected) {
        onClassChange(nextClass(classes, instance.class));
      }
      return;
    }
    onInstancesChange(
      instances.map((item) =>
        item.id === gesture.id ? { ...item, bbox: gesture.box } : item,
      ),
    );
  };

  const onPointerCancel = (event: React.PointerEvent) => {
    if (!gesture) pan.onPointerCancel(event);
    else if (gesture.pointerId === event.pointerId) setGesture(null);
  };

  const onLostPointerCapture = (event: React.PointerEvent) => {
    if (gesture && gesture.pointerId === event.pointerId) setGesture(null);
  };

  const cursor = pan.dragging ? "grabbing" : editable ? "crosshair" : "grab";

  return (
    <Layer
      image={image}
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
    >
      <rect width={image.width} height={image.height} fill="transparent" />
      {gesture?.kind === "create" && gesture.box && (
        <Box box={gesture.box} color={classColor(classes, activeClass).hex} />
      )}
      {shown
        ? instances.map((instance, index) => {
            const hidden = hiddenIds?.has(instance.id) ?? false;
            const box =
              gesture && gesture.kind !== "create" && gesture.id === instance.id
                ? gesture.box
                : instance.bbox;
            const selected = instance.id === selectedId;
            const highlighted = highlightedIds?.has(instance.id) ?? false;
            return (
              <g
                key={instance.id}
                data-instance-id={instance.id}
                opacity={
                  hidden ? 0 : muted && !selected && !highlighted ? 0.42 : 1
                }
              >
                <Box
                  box={box}
                  color={classColor(classes, instance.class).hex}
                  ordinal={layers.has("ids") ? index + 1 : undefined}
                  selected={selected || highlighted}
                  grips={selected && editable}
                  cursor={editable ? "move" : undefined}
                />
              </g>
            );
          })
        : null}
    </Layer>
  );
}

export function DetectionLayer({
  image,
  classes,
  instances,
}: {
  image: ImageSize;
  classes: readonly string[];
  instances: AnnotationInstance[];
}) {
  return (
    <Layer image={image} pointerEvents="none">
      {instances.map(({ id, class: name, bbox }) => (
        <rect
          key={id}
          {...bbox}
          fill="none"
          stroke={classColor(classes, name).hex}
          strokeWidth={LINE_WIDTH}
          strokeOpacity={0.75}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </Layer>
  );
}

const DIFF_COLORS = {
  add: "var(--color-success)",
  update: "var(--color-warning)",
  split: "var(--color-warning)",
  merge: "var(--color-warning)",
  remove: "var(--color-error)",
  flag: "var(--color-warning)",
} as const;

export function SuggestionLayer({
  image,
  classes,
  rows,
  focused,
  hideFocused = false,
}: {
  image: ImageSize;
  classes: readonly string[];
  rows: PendingSuggestion[];
  focused?: string;
  hideFocused?: boolean;
}) {
  const { scale } = useViewport();
  const halo = 3 / scale;
  return (
    <Layer image={image} pointerEvents="none">
      {rows.map((row) => {
        const selected = row.id === focused;
        if (selected && hideFocused) return null;
        const { op, delta } = row;
        const diffColor = DIFF_COLORS[op.type];
        const region = flagRegion(op);
        const flagBox = region
          ? {
              id: row.id,
              bbox: region.width
                ? region
                : {
                    x: region.x - 6 / scale,
                    y: region.y - 6 / scale,
                    width: 12 / scale,
                    height: 12 / scale,
                  },
            }
          : null;
        const moved =
          selected &&
          op.type !== "remove" &&
          op.type !== "flag" &&
          delta.before.some(
            (before) =>
              !delta.after.some(
                (after) =>
                  after.id === before.id && sameBox(before.bbox, after.bbox),
              ),
          );
        return (
          <g key={row.id} opacity={focused && !selected ? 0.45 : 1}>
            {moved
              ? delta.before.map(({ id, bbox }) => (
                  <rect
                    key={`before-${id}`}
                    {...bbox}
                    fill="none"
                    stroke={diffColor}
                    opacity={0.5}
                    strokeWidth={LINE_WIDTH}
                    strokeDasharray="3 3"
                    vectorEffect="non-scaling-stroke"
                  />
                ))
              : null}
            {op.type === "remove"
              ? delta.before.map(({ id, bbox }) => (
                  <rect
                    key={id}
                    {...bbox}
                    fill={diffColor}
                    fillOpacity={0.14}
                    stroke={diffColor}
                    strokeWidth={selected ? 2.5 : 2}
                    strokeDasharray="5 3"
                    vectorEffect="non-scaling-stroke"
                  />
                ))
              : op.type === "flag"
                ? [
                    ...delta.before.map(({ id, bbox }) => ({ id, bbox })),
                    ...(flagBox ? [flagBox] : []),
                  ].map(({ id, bbox }) => (
                    <rect
                      key={id}
                      x={bbox.x - halo}
                      y={bbox.y - halo}
                      width={bbox.width + 2 * halo}
                      height={bbox.height + 2 * halo}
                      fill={diffColor}
                      fillOpacity={0.1}
                      stroke={diffColor}
                      strokeWidth={selected ? 2.5 : 2}
                      strokeDasharray="5 3"
                      vectorEffect="non-scaling-stroke"
                    />
                  ))
                : delta.after.map(({ id, bbox, class: name }) => {
                    const boxColor = classColor(classes, name).hex;
                    return (
                      <g key={id}>
                        <rect
                          x={bbox.x - halo}
                          y={bbox.y - halo}
                          width={bbox.width + 2 * halo}
                          height={bbox.height + 2 * halo}
                          fill="none"
                          stroke={diffColor}
                          opacity={selected ? 0.95 : 0.72}
                          strokeWidth={selected ? 2 : 1.5}
                          strokeDasharray="5 3"
                          vectorEffect="non-scaling-stroke"
                        />
                        <rect
                          {...bbox}
                          fill={boxColor}
                          fillOpacity={selected ? 0.14 : 0.08}
                          stroke={boxColor}
                          strokeWidth={selected ? 2.5 : 2}
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    );
                  })}
          </g>
        );
      })}
    </Layer>
  );
}
