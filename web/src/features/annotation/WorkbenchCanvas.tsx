import { useState } from "react";

import {
  type PendingSuggestion,
  type Review,
  sourceInstances,
} from "../../domain/annotation/readings";
import type { AnnotationInstance } from "../../domain/annotation/schema";
import type { WorkbenchView } from "../../domain/annotation/workbench";
import type { DishCircle, DishState } from "../../domain/images/coverage";
import type { ImageRectangle } from "../../domain/images/geometry";
import type { Model } from "../../domain/models/schema";
import {
  ImageViewport,
  type ViewportFocus,
} from "../../ui/viewport/ImageViewport";
import {
  ChecksLayer,
  DetectionLayer,
  EditableBoxLayer,
  SuggestionLayer,
} from "./box-layers";
import { DishLayer } from "./DishFraming";
import { usePeekKey } from "./keys";
import type { LayerKey } from "./layers";
import type { ImageSession } from "./session";
import { LayerControls } from "./tools";

const NOTHING_DRAWN: ReadonlySet<LayerKey> = new Set();
const BOXES_ONLY: ReadonlySet<LayerKey> = new Set(["boxes"]);

/** The one viewport of the workbench. Modes change its layers and never remount it. */
export function WorkbenchCanvas({
  model,
  review,
  dish,
  session,
  view,
  instances,
  focused,
  checks,
  focus,
  detecting,
  panning,
  stepping,
  onSelect,
  onCircle,
}: {
  model: Model;
  review: Review;
  dish: DishState;
  session: ImageSession;
  view: WorkbenchView;
  /** The boxes the mode shows, which are not always the draft. */
  instances: AnnotationInstance[];
  focused: PendingSuggestion | undefined;
  checks: { id: string; bbox: ImageRectangle }[];
  focus: ViewportFocus | null;
  detecting: boolean;
  panning: boolean;
  stepping: boolean;
  onSelect: (id: string | null) => void;
  onCircle: (circle: DishCircle) => void;
}) {
  const [layers, setLayers] = useState<ReadonlySet<LayerKey>>(
    () => new Set(["boxes", "checks", "dish"]),
  );
  const peeking = usePeekKey();
  const { mode, circle } = view;
  const { classes } = model;
  const framed = model.area === "dish";
  const previewing = mode.kind === "preview";
  /** Another version of the boxes stands in for the draft. */
  const substituted = previewing || mode.kind === "compare";
  const before = mode.kind === "suggestion" && mode.before;
  const drawn = peeking ? NOTHING_DRAWN : layers;
  const suggesting = !previewing && !review.pendingScan;
  const changedIds =
    !previewing && focused?.delta.before.length
      ? new Set(focused.delta.before.map((box) => box.id))
      : undefined;
  const detections = detecting ? sourceInstances(review, "detection") : null;
  return (
    <ImageViewport
      image={{
        digest: review.ref.digest,
        width: review.width,
        height: review.height,
      }}
      filename={review.filename}
      focus={focus}
      pending={stepping}
      controls={
        <LayerControls
          available={[
            "boxes",
            "ids",
            ...(session.scanOnCanvas ? ["checks" as const] : []),
            ...(framed ? ["dish" as const] : []),
          ]}
          layers={layers}
          onLayersChange={setLayers}
        />
      }
    >
      <EditableBoxLayer
        image={review}
        classes={classes}
        instances={instances}
        layers={substituted ? BOXES_ONLY : drawn}
        panning={panning || !view.drawable}
        muted={suggesting && review.pendingAi.length > 0}
        hiddenIds={
          before || focused?.op.type === "flag" ? undefined : changedIds
        }
        highlightedIds={before ? changedIds : undefined}
        activeClass={session.activeClass}
        selectedId={substituted ? null : session.selectedId}
        onSelect={onSelect}
        onClassChange={session.changeClass}
        onInstancesChange={session.replaceInstances}
      />
      {detections && !substituted && !peeking ? (
        <DetectionLayer
          image={review}
          classes={classes}
          instances={detections}
        />
      ) : null}
      {suggesting && drawn.has("boxes") ? (
        <SuggestionLayer
          image={review}
          classes={classes}
          rows={review.pendingAi}
          focused={focused?.id}
          hideFocused={before}
        />
      ) : null}
      {framed && !previewing && (circle || drawn.has("dish")) ? (
        <DishLayer
          image={review}
          circle={circle ?? dish.circle}
          onChange={mode.kind === "dish" ? onCircle : undefined}
        />
      ) : null}
      <ChecksLayer
        image={review}
        checks={checks}
        layers={substituted ? NOTHING_DRAWN : drawn}
      />
    </ImageViewport>
  );
}
