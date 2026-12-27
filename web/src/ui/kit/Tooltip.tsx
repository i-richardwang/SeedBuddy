import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import {
  cloneElement,
  createContext,
  type ReactElement,
  type ReactNode,
  type Ref,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";

import { defaultPortalContainer, triggerRender } from "./floating";
import { Hotkey } from "./Hotkey";
import {
  useDestroyOnLostTrigger,
  useMarkPositionerAtOrigin,
  usePopupHandleStore,
} from "./popupHandle";
import { mergeRefs } from "./refs";

const OPEN_DELAY = 400;
const CLOSE_DELAY = 100;

type TooltipPlacement = "top" | "right" | "bottom";

export interface TooltipProps {
  children: ReactElement;
  disabled?: boolean;
  hotkey?: string;
  placement?: TooltipPlacement;
  title?: ReactNode;
}

type TooltipItem = Pick<TooltipProps, "hotkey" | "placement" | "title">;

type TooltipHandle = ReturnType<typeof BaseTooltip.createHandle<TooltipItem>>;

const TooltipGroupContext = createContext<TooltipHandle | null>(null);

function TooltipContent({ hotkey, title }: TooltipItem) {
  return (
    <>
      {title}
      {hotkey ? <Hotkey compact keys={hotkey} /> : null}
    </>
  );
}

export function Tooltip({
  children,
  disabled,
  title,
  hotkey,
  placement = "top",
}: TooltipProps) {
  const group = use(TooltipGroupContext);
  if (title == null && !hotkey) return children;

  const child = children as ReactElement<Record<string, unknown>>;
  // Preserve the child's id only when Tooltip merges directly onto a popup trigger (not when wrapping a disabled control).
  const popupTriggerId =
    !child.props.disabled &&
    child.props["aria-haspopup"] !== undefined &&
    typeof child.props.id === "string"
      ? child.props.id
      : undefined;
  // Disabled controls ignore pointer events; wrap in a span so the tooltip can trigger.
  const render = child.props.disabled ? (
    <span className="ui-tooltip-disabled-trigger">{children}</span>
  ) : (
    triggerRender(children)
  );

  if (group) {
    return (
      <BaseTooltip.Trigger
        closeDelay={CLOSE_DELAY}
        delay={OPEN_DELAY}
        disabled={disabled}
        handle={group}
        id={popupTriggerId}
        payload={{ hotkey, placement, title }}
        render={render}
      />
    );
  }

  return (
    <BaseTooltip.Root disabled={disabled}>
      <BaseTooltip.Trigger
        closeDelay={CLOSE_DELAY}
        delay={OPEN_DELAY}
        id={popupTriggerId}
        render={render}
      />
      <BaseTooltip.Portal container={defaultPortalContainer()}>
        <BaseTooltip.Positioner
          className="ui-tooltip-positioner"
          side={placement}
          sideOffset={6}
        >
          <BaseTooltip.Popup className="ui-tooltip-popup">
            <BaseTooltip.Viewport className="ui-tooltip-viewport">
              <TooltipContent hotkey={hotkey} title={title} />
            </BaseTooltip.Viewport>
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

export function OverflowTooltip({
  children,
  placement,
  title,
}: {
  children: ReactElement;
  placement?: TooltipPlacement;
  title: string;
}) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [cut, setCut] = useState(false);
  const child = children as ReactElement<{ ref?: Ref<HTMLElement> }>;
  const childRef = child.props.ref;
  const ref = useMemo(
    () => (childRef ? mergeRefs([childRef, setNode]) : setNode),
    [childRef],
  );

  useEffect(() => {
    if (!node) return;
    const measure = () =>
      setCut(
        node.scrollWidth > node.clientWidth ||
          node.scrollHeight > node.clientHeight,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, title]);

  return (
    <Tooltip disabled={!cut} placement={placement} title={title}>
      {cloneElement(child, { ref })}
    </Tooltip>
  );
}

export function TooltipGroup({ children }: { children: ReactNode }) {
  const [{ handle, key }, setHandle] = useState(() => ({
    handle: BaseTooltip.createHandle<TooltipItem>(),
    key: 0,
  }));
  const destroy = useCallback(() => {
    setHandle(({ key }) => ({
      handle: BaseTooltip.createHandle<TooltipItem>(),
      key: key + 1,
    }));
  }, []);

  const store = usePopupHandleStore(handle);
  useDestroyOnLostTrigger(store, destroy);
  useMarkPositionerAtOrigin(store);

  return (
    <TooltipGroupContext value={handle}>
      {/* Keep children outside Root so replacing the handle remounts only Root, not triggers. */}
      {children}
      <BaseTooltip.Root handle={handle} key={key}>
        {({ payload }) => {
          const item = payload as TooltipItem | undefined;
          if (!item) return null;
          const placement = item.placement ?? "top";
          return (
            <BaseTooltip.Portal container={defaultPortalContainer()}>
              <BaseTooltip.Positioner
                className="ui-tooltip-positioner"
                side={placement}
                sideOffset={6}
              >
                <BaseTooltip.Popup className="ui-tooltip-popup">
                  <BaseTooltip.Viewport className="ui-tooltip-viewport">
                    <TooltipContent hotkey={item.hotkey} title={item.title} />
                  </BaseTooltip.Viewport>
                </BaseTooltip.Popup>
              </BaseTooltip.Positioner>
            </BaseTooltip.Portal>
          );
        }}
      </BaseTooltip.Root>
    </TooltipGroupContext>
  );
}
