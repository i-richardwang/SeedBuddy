import { Maximize2, Minus, Plus } from "lucide-react";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import type { Point } from "../../domain/annotation/geometry";
import type { ImageSize } from "../../domain/annotation/schema";
import type { DishCircle } from "../../domain/images/coverage";
import { m } from "../../paraglide/messages";
import { useIsomorphicLayoutEffect } from "../hooks/useIsomorphicLayoutEffect";
import { ActionIcon } from "../kit/ActionIcon";
import { Text } from "../kit/Text";
import { Toolbar, ToolbarButton, ToolbarSeparator } from "../kit/Toolbar";
import { formatPercent } from "../numbers";
import { loadPicture, pictureSrc, previewSrc } from "./picture";
import {
  FILL,
  focusedOn,
  pannedTo,
  placedView,
  type RelativeView,
  relativeView,
  resolveView,
  type Size,
  scaleBounds,
  type View,
  type ViewIntent,
  zoomedAbout,
} from "./viewport";

const ZOOM_PER_WHEEL_PIXEL = 0.0015;
const ZOOM_STEP = 1.25;
const CLICK_SLOP = 3;

interface ScreenPoint {
  clientX: number;
  clientY: number;
}

interface ViewportHandle {
  /** Screen pixels per image pixel. */
  scale: number;
  /** Screen pixels per device pixel (1 / devicePixelRatio). */
  devicePixel: number;
  toImagePoint: (event: ScreenPoint) => Point;
  panOrigin: (event: ScreenPoint) => Point;
  panTo: (x: number, y: number) => void;
}

// Re-register matchMedia on each change because a resolution query only fires when leaving its exact DPR.
function subscribePixelRatio(onChange: () => void) {
  let query: MediaQueryList;
  const listen = () => {
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", changed, { once: true });
  };
  const changed = () => {
    listen();
    onChange();
  };
  listen();
  return () => query.removeEventListener("change", changed);
}

const usePixelRatio = () =>
  useSyncExternalStore(
    subscribePixelRatio,
    () => window.devicePixelRatio,
    () => 1,
  );

const ViewportContext = createContext<ViewportHandle | null>(null);

export function useViewport(): ViewportHandle {
  const handle = use(ViewportContext);
  if (!handle) throw new Error("useViewport requires ImageViewport");
  return handle;
}

interface Drag {
  pointerId: number;
  origin: Point;
  start: ScreenPoint;
  moved: boolean;
}

/** Pointer drag-to-pan handler; invokes `onPress` on pointerup if movement stayed within CLICK_SLOP. */
export function usePanGesture(
  viewport: ViewportHandle,
  onPress?: (point: Point) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  return {
    dragging: drag?.moved === true,
    onPointerDown(event: React.PointerEvent) {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({
        pointerId: event.pointerId,
        origin: viewport.panOrigin(event),
        start: { clientX: event.clientX, clientY: event.clientY },
        moved: false,
      });
    },
    onPointerMove(event: React.PointerEvent) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const moved =
        drag.moved ||
        Math.hypot(
          event.clientX - drag.start.clientX,
          event.clientY - drag.start.clientY,
        ) > CLICK_SLOP;
      if (!moved) return;
      if (!drag.moved) setDrag({ ...drag, moved: true });
      viewport.panTo(
        event.clientX - drag.origin.x,
        event.clientY - drag.origin.y,
      );
    },
    onPointerUp(event: React.PointerEvent) {
      if (!drag || drag.pointerId !== event.pointerId) return;
      setDrag(null);
      if (!drag.moved) onPress?.(viewport.toImagePoint(event));
    },
    onPointerCancel(event: React.PointerEvent) {
      if (drag?.pointerId === event.pointerId) setDrag(null);
    },
    onLostPointerCapture(event: React.PointerEvent) {
      if (drag?.pointerId === event.pointerId) setDrag(null);
    },
  };
}

function usePictureArrived(digest: string): boolean {
  const [arrived, setArrived] = useState<string | null>(null);
  useEffect(() => {
    const picture = loadPicture(pictureSrc(digest));
    let wanted = true;
    void picture.ready.then((ready) => {
      if (ready && wanted) setArrived(digest);
    });
    return () => {
      wanted = false;
      picture.release();
    };
  }, [digest]);
  return arrived === digest;
}

/** Image region to center in view; changing `key` re-triggers focus. */
export interface ViewportFocus {
  key: string;
  region: { x: number; y: number; width: number; height: number };
}

/** Shared relative view state for synchronizing pan/zoom across multiple viewports. */
export interface ViewportLink {
  view: RelativeView;
  onChange: (update: (view: RelativeView) => RelativeView) => void;
}

export function ImageViewport({
  image,
  filename,
  focus,
  pending = false,
  link,
  circle = null,
  controls,
  showZoom = true,
  children,
}: {
  image: ImageSize & { digest: string };
  filename: string;
  focus?: ViewportFocus | null;
  pending?: boolean;
  link?: ViewportLink;
  /** Frames this circle in place of the whole image, so that linked viewports line up on theirs. */
  circle?: DishCircle | null;
  controls?: ReactNode;
  showZoom?: boolean;
  children?: ReactNode;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Size | null>(null);
  const [ownView, setOwnView] = useState<RelativeView>(FILL);
  const relative = link?.view ?? ownView;
  const onRelativeChange = link?.onChange ?? setOwnView;
  const { width, height } = image;
  const arrived = usePictureArrived(image.digest);
  const size = useMemo(
    () => ({ width, height, circle }),
    [width, height, circle],
  );
  const view = useMemo(
    () => placedView(relative, frame, size),
    [relative, frame, size],
  );
  // Use functional state update so rapid wheel events between frames all accumulate.
  const change = useCallback(
    (update: (current: View) => ViewIntent) => {
      if (!frame) return;
      onRelativeChange((previous) =>
        relativeView(
          resolveView(update(placedView(previous, frame, size)), frame, size),
          frame,
          size,
        ),
      );
    },
    [onRelativeChange, frame, size],
  );

  useIsomorphicLayoutEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const measure = () =>
      setFrame({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = frameRef.current;
    if (!element || !frame) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const anchor = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      change((current) =>
        zoomedAbout(
          current,
          anchor,
          current.scale * Math.exp(-event.deltaY * ZOOM_PER_WHEEL_PIXEL),
          frame,
          size,
        ),
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [frame, size, change]);

  const focusKey = focus?.key;
  const focusRegion = useEffectEvent(() => {
    if (focus && frame) change(() => focusedOn(focus.region, frame, size));
  });
  const measured = frame !== null;
  useEffect(() => {
    if (focusKey !== undefined && measured) focusRegion();
  }, [focusKey, measured]);

  const panTo = useCallback(
    (x: number, y: number) => change((current) => pannedTo(current, x, y)),
    [change],
  );
  const devicePixel = 1 / usePixelRatio();
  const handle = useMemo<ViewportHandle>(
    () => ({
      scale: view.scale,
      devicePixel,
      toImagePoint: (event) => {
        const rect = frameRef.current!.getBoundingClientRect();
        return {
          x: (event.clientX - rect.left - view.x) / view.scale,
          y: (event.clientY - rect.top - view.y) / view.scale,
        };
      },
      panOrigin: (event) => ({
        x: event.clientX - view.x,
        y: event.clientY - view.y,
      }),
      panTo,
    }),
    [view, devicePixel, panTo],
  );
  const pan = usePanGesture(handle);
  const bounds = frame ? scaleBounds(frame, size) : null;
  const canZoomOut = bounds !== null && view.scale > bounds.min + 1e-6;
  const canZoomIn = bounds !== null && view.scale < bounds.max - 1e-6;
  const zoomBy = (factor: number) => {
    if (!frame) return;
    const center = { x: frame.width / 2, y: frame.height / 2 };
    change((current) =>
      zoomedAbout(current, center, current.scale * factor, frame, size),
    );
  };

  return (
    <div
      ref={frameRef}
      className="relative h-full min-h-0 w-full flex-1 overflow-hidden select-none"
      style={{ cursor: pan.dragging ? "grabbing" : "grab" }}
      onPointerDown={pan.onPointerDown}
      onPointerMove={pan.onPointerMove}
      onPointerUp={pan.onPointerUp}
      onPointerCancel={pan.onPointerCancel}
      onLostPointerCapture={pan.onLostPointerCapture}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{
          width,
          height,
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          opacity: pending ? 0.6 : 1,
          transition: "opacity var(--duration-slow) var(--ease-out)",
          transitionDelay: pending ? "var(--duration-slow)" : "0s",
        }}
      >
        <img
          src={previewSrc(image.digest)}
          alt={filename}
          width={width}
          height={height}
          decoding="sync"
          draggable={false}
          className="block h-full w-full"
        />
        {arrived ? (
          <img
            src={pictureSrc(image.digest)}
            alt=""
            width={width}
            height={height}
            decoding="sync"
            draggable={false}
            className="absolute inset-0 h-full w-full"
          />
        ) : null}
        <ViewportContext value={handle}>{children}</ViewportContext>
      </div>
      {showZoom || controls ? (
        // The inset wrapper bounds the bar to the pane, so on narrow panes it scrolls instead of bleeding past the left edge.
        <div className="pointer-events-none absolute inset-x-3 bottom-3 flex justify-end *:pointer-events-auto">
          <Toolbar
            aria-label={m.ui_viewport_zoom()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {showZoom ? (
              <>
                <ToolbarButton
                  render={
                    <ActionIcon
                      icon={Minus}
                      size="small"
                      title={m.viewport_zoom_out()}
                      disabled={!canZoomOut}
                      onClick={() => zoomBy(1 / ZOOM_STEP)}
                    />
                  }
                />
                <Text
                  as="span"
                  size="xs"
                  type="secondary"
                  className="w-12 flex-none text-center tabular-nums"
                >
                  {formatPercent(view.scale)}
                </Text>
                <ToolbarButton
                  render={
                    <ActionIcon
                      icon={Plus}
                      size="small"
                      title={m.viewport_zoom_in()}
                      disabled={!canZoomIn}
                      onClick={() => zoomBy(ZOOM_STEP)}
                    />
                  }
                />
                <ToolbarButton
                  render={
                    <ActionIcon
                      icon={Maximize2}
                      size="small"
                      title={m.ui_viewport_fill()}
                      disabled={view.filled}
                      onClick={() => change(() => FILL)}
                    />
                  }
                />
              </>
            ) : null}
            {showZoom && controls ? <ToolbarSeparator /> : null}
            {controls}
          </Toolbar>
        </div>
      ) : null}
    </div>
  );
}
