import { useRef, useState } from "react";

import type { Review } from "../../domain/annotation/readings";
import {
  DISH_GEOMETRY,
  type DishCircle,
  type DishOverride,
  type DishState,
} from "../../domain/images/coverage";
import {
  resetImageDishOverride,
  setImageDishOverride,
} from "../../functions/images";
import { m } from "../../paraglide/messages";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { Button } from "../../ui/kit/Button";
import { Flexbox } from "../../ui/kit/Flex";
import { WorkbenchSection } from "../../ui/shell/Workbench";
import { useViewport } from "../../ui/viewport/ImageViewport";
import { DishStatusTag } from "../images/dish-status";

export function DishControls({
  image,
  dish,
  circle,
  onCircle,
  disabled,
}: {
  image: Review;
  dish: DishState;
  circle: DishCircle | null;
  onCircle: (circle: DishCircle | null) => void;
  disabled: boolean;
}) {
  const action = useAsyncAction();
  const save = (override: DishOverride | null) =>
    void action.run(
      () =>
        override
          ? setImageDishOverride({
              data: { digest: image.ref.digest, override },
            })
          : resetImageDishOverride({ data: { digest: image.ref.digest } }),
      m.dish_failed(),
      { onSuccess: () => onCircle(null) },
    );
  const needsAttention = dish.status === "absent" || circle !== null;
  const [open, setOpen] = useState(needsAttention);
  const [wasAttention, setWasAttention] = useState(needsAttention);
  if (needsAttention !== wasAttention) {
    setWasAttention(needsAttention);
    if (needsAttention) setOpen(true);
  }
  return (
    <WorkbenchSection
      collapsible
      open={open}
      onOpenChange={setOpen}
      title={m.dish_framing()}
      badge={<DishStatusTag status={dish.status} />}
    >
      <Flexbox horizontal wrap="wrap" gap={8}>
        {circle ? (
          <>
            <Button
              size="small"
              type="primary"
              disabled={disabled || action.busy}
              onClick={() => save({ kind: "dish", circle })}
            >
              {m.save_action()}
            </Button>
            <Button
              size="small"
              disabled={action.busy}
              onClick={() => onCircle(null)}
            >
              {m.ui_cancel()}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="small"
              disabled={disabled || action.busy}
              onClick={() =>
                onCircle(
                  dish.circle ?? {
                    x: image.width / 2,
                    y: image.height / 2,
                    radius: Math.min(image.width, image.height) * 0.45,
                  },
                )
              }
            >
              {m.dish_adjust()}
            </Button>
            <Button
              size="small"
              disabled={disabled || action.busy || dish.status === "disabled"}
              onClick={() => save({ kind: "full" })}
            >
              {m.dish_full()}
            </Button>
            <Button
              size="small"
              disabled={disabled || action.busy || dish.source === "auto"}
              onClick={() => save(null)}
            >
              {m.dish_reset()}
            </Button>
          </>
        )}
      </Flexbox>
    </WorkbenchSection>
  );
}

export function DishLayer({
  image,
  circle,
  onChange,
}: {
  image: { width: number; height: number };
  circle: DishCircle | null;
  onChange?: (circle: DishCircle) => void;
}) {
  const viewport = useViewport();
  const [dragging, setDragging] = useState<"center" | "radius" | null>(null);
  const drag = useRef<{
    id: number;
    kind: "center" | "radius";
    dx: number;
    dy: number;
    radiusOffset: number;
  } | null>(null);
  if (!circle) return null;
  const endDrag = () => {
    drag.current = null;
    setDragging(null);
  };
  // Keep the handle reachable even when the circle extends past every edge.
  const dx = (circle.x < image.width / 2 ? image.width : 0) - circle.x;
  const dy = (circle.y < image.height / 2 ? image.height : 0) - circle.y;
  const fraction = Math.min(1, circle.radius / Math.hypot(dx, dy));
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${image.width} ${image.height}`}
      className="absolute inset-0 h-full w-full"
      pointerEvents="none"
      onPointerMove={(e) => {
        const handle = drag.current;
        if (!onChange || handle?.id !== e.pointerId) return;
        const p = viewport.toImagePoint(e);
        onChange(
          handle.kind === "center"
            ? {
                ...circle,
                x: Math.max(0, Math.min(image.width - 1, p.x + handle.dx)),
                y: Math.max(0, Math.min(image.height - 1, p.y + handle.dy)),
              }
            : {
                ...circle,
                radius: Math.min(
                  Math.max(image.width, image.height),
                  Math.max(
                    1,
                    Math.hypot(p.x - circle.x, p.y - circle.y) +
                      handle.radiusOffset,
                  ),
                ),
              },
        );
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    >
      <circle
        cx={circle.x}
        cy={circle.y}
        r={circle.radius}
        fill="none"
        stroke="var(--color-primary)"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={circle.x}
        cy={circle.y}
        r={circle.radius * (1 + DISH_GEOMETRY.coverageMargin)}
        fill="none"
        stroke="var(--color-primary)"
        strokeDasharray="5 4"
        vectorEffect="non-scaling-stroke"
      />
      {onChange &&
        (["center", "radius"] as const).map((kind) => (
          <circle
            key={kind}
            cx={kind === "center" ? circle.x : circle.x + dx * fraction}
            cy={kind === "center" ? circle.y : circle.y + dy * fraction}
            r={7 / viewport.scale}
            fill="var(--color-primary)"
            stroke="var(--color-container)"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            pointerEvents="all"
            className={dragging === kind ? "cursor-grabbing" : "cursor-grab"}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              const p = viewport.toImagePoint(e);
              setDragging(kind);
              drag.current = {
                id: e.pointerId,
                kind,
                dx: circle.x - p.x,
                dy: circle.y - p.y,
                radiusOffset:
                  circle.radius - Math.hypot(p.x - circle.x, p.y - circle.y),
              };
            }}
          />
        ))}
    </svg>
  );
}
