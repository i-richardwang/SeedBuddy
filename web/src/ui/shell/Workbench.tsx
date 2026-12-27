import { PanelRightClose, PanelRightOpen } from "lucide-react";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { m } from "../../paraglide/messages";
import { useIsomorphicLayoutEffect } from "../hooks/useIsomorphicLayoutEffect";
import { ActionIcon } from "../kit/ActionIcon";
import { AppShellFlush } from "../kit/AppShell";
import { Empty, type EmptyProps } from "../kit/Empty";
import { useIsCompact } from "../kit/mediaQuery";
import { SidePanel } from "../kit/SidePanel";
import { Skeleton } from "../kit/Skeleton";
import { Toolbar } from "../kit/Toolbar";
import { StepperSkeleton } from "../Stepper";
import {
  ShellActions,
  ShellInspectorToggle,
  ShellTrail,
  useInspectorFold,
} from "./Shell";

const FloatSlots = createContext<{
  toolbar: HTMLElement | null;
  alert: HTMLElement | null;
  reviewBar: HTMLElement | null;
  footer: HTMLElement | null;
} | null>(null);

const StatusSlot = createContext<HTMLElement | null>(null);

const InspectorSlot = createContext<{
  node: HTMLElement | null;
  mount: () => () => void;
  revealImage: () => void;
} | null>(null);

interface SideViewHead {
  title: string;
  onBack: () => void;
  previewing: boolean;
}

const SideViewSlot = createContext<{
  node: HTMLElement | null;
  show: (view: SideViewHead) => () => void;
} | null>(null);

export function Workbench({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const compact = useIsCompact();
  const fold = useInspectorFold();
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const [alertSlot, setAlertSlot] = useState<HTMLDivElement | null>(null);
  const [reviewBarSlot, setReviewBarSlot] = useState<HTMLDivElement | null>(
    null,
  );
  const [footerSlot, setFooterSlot] = useState<HTMLDivElement | null>(null);
  const [statusSlot, setStatusSlot] = useState<HTMLSpanElement | null>(null);
  const [inspectorNode, setInspectorNode] = useState<HTMLDivElement | null>(
    null,
  );
  const [inspectors, setInspectors] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const mountInspector = useCallback(() => {
    setInspectors((count) => count + 1);
    return () => setInspectors((count) => count - 1);
  }, []);
  const [sideView, setSideView] = useState<SideViewHead | null>(null);
  const [sideViewNode, setSideViewNode] = useState<HTMLDivElement | null>(null);
  const showSideView = useCallback((view: SideViewHead) => {
    setSideView(view);
    return () => setSideView((current) => (current === view ? null : current));
  }, []);
  const revealImage = useCallback(() => setDrawerOpen(false), []);
  const hasInspector = inspectors > 0;
  // A side view opens the panel over a folded or closed inspector; leaving it restores the prior state.
  const panelOpen =
    sideView !== null || (compact ? drawerOpen : !fold.collapsed);

  return (
    <FloatSlots
      value={{
        toolbar: toolbarSlot,
        alert: alertSlot,
        reviewBar: reviewBarSlot,
        footer: footerSlot,
      }}
    >
      <InspectorSlot
        value={{ node: inspectorNode, mount: mountInspector, revealImage }}
      >
        <SideViewSlot value={{ node: sideViewNode, show: showSideView }}>
          <StatusSlot value={statusSlot}>
            <h1 className="sr-only">{title}</h1>
            <ShellTrail
              status={<span ref={setStatusSlot} className="contents" />}
            />
            <AppShellFlush>
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-container-secondary">
                <div className="pointer-events-none absolute inset-x-0 top-3 z-float flex flex-col items-center gap-2 px-3">
                  <div
                    ref={setToolbarSlot}
                    className="pointer-events-auto flex max-w-full items-center gap-2 empty:hidden"
                  />
                  <div
                    ref={setAlertSlot}
                    data-alert-surface="floating"
                    className="pointer-events-auto flex w-full max-w-md flex-col gap-2 empty:hidden"
                  />
                </div>
                {children}
                <div
                  ref={setReviewBarSlot}
                  className="flex flex-none flex-wrap items-center gap-2 border-t bg-container px-3 py-2 empty:hidden"
                />
                <div
                  ref={setFooterSlot}
                  className="flex h-11 min-w-0 flex-none items-center gap-3 border-t bg-container px-3 empty:hidden"
                />
              </div>
              {hasInspector || sideView ? (
                <SidePanel
                  open={panelOpen}
                  title={m.workbench_inspector()}
                  view={
                    sideView && {
                      ...sideView,
                      content: (
                        <div ref={setSideViewNode} className="contents" />
                      ),
                    }
                  }
                  onClose={() => {
                    sideView?.onBack();
                    setDrawerOpen(false);
                  }}
                >
                  <div ref={setInspectorNode} className="contents" />
                </SidePanel>
              ) : null}
            </AppShellFlush>
            {hasInspector ? (
              <ShellInspectorToggle>
                <ActionIcon
                  aria-expanded={panelOpen}
                  icon={!panelOpen ? PanelRightOpen : PanelRightClose}
                  size="header"
                  title={m.workbench_inspector()}
                  tooltipProps={{ placement: "bottom" }}
                  onClick={() => {
                    if (panelOpen) sideView?.onBack();
                    if (compact) setDrawerOpen(!panelOpen);
                    else if (fold.collapsed !== panelOpen)
                      fold.onCollapsedChange(panelOpen);
                  }}
                />
              </ShellInspectorToggle>
            ) : null}
          </StatusSlot>
        </SideViewSlot>
      </InspectorSlot>
    </FloatSlots>
  );
}

export function WorkbenchStatus({ children }: { children: ReactNode }) {
  const slot = use(StatusSlot);
  if (!slot) return null;
  return createPortal(children, slot);
}

export function WorkbenchInspector({ children }: { children: ReactNode }) {
  const slot = use(InspectorSlot);
  if (!slot) {
    throw new Error("WorkbenchInspector requires Workbench");
  }
  const { mount } = slot;
  useIsomorphicLayoutEffect(mount, [mount]);
  if (!slot.node) return null;
  return createPortal(children, slot.node);
}

/** Mounts a secondary view over the inspector and preserves the underlying sections. */
export function WorkbenchSideView({
  title,
  onBack,
  previewing = false,
  children,
}: {
  title: string;
  onBack: () => void;
  /** Keeps the canvas interactive while the compact panel previews a revision. */
  previewing?: boolean;
  children: ReactNode;
}) {
  const slot = use(SideViewSlot);
  if (!slot) {
    throw new Error("WorkbenchSideView requires Workbench");
  }
  const back = useRef(onBack);
  useIsomorphicLayoutEffect(() => {
    back.current = onBack;
  });
  const { show } = slot;
  useIsomorphicLayoutEffect(
    () => show({ title, previewing, onBack: () => back.current() }),
    [show, title, previewing],
  );
  if (!slot.node) return null;
  return createPortal(children, slot.node);
}

export function useRevealWorkbenchImage() {
  const slot = use(InspectorSlot);
  if (!slot) throw new Error("Image tools require Workbench");
  return slot.revealImage;
}

export {
  SidePanelSection as WorkbenchSection,
  SidePanelSectionSkeleton as WorkbenchSectionSkeleton,
} from "../kit/SidePanel";

export function WorkbenchToolbar({
  label,
  children,
  inert,
}: {
  label: string;
  children: ReactNode;
  inert?: boolean;
}) {
  const slot = use(FloatSlots)?.toolbar;
  if (!slot) return null;
  return createPortal(
    <Toolbar aria-label={label} inert={inert || undefined}>
      {children}
    </Toolbar>,
    slot,
  );
}

export function WorkbenchReviewBar({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const slot = use(FloatSlots)?.reviewBar;
  if (!slot) return null;
  return createPortal(
    <section aria-label={label} className="contents">
      {children}
    </section>,
    slot,
  );
}

export function WorkbenchFooter({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const slot = use(FloatSlots)?.footer;
  if (!slot) return null;
  return createPortal(
    <nav aria-label={label} className="contents">
      {children}
    </nav>,
    slot,
  );
}

export function WorkbenchAlert({ children }: { children: ReactNode }) {
  const slot = use(FloatSlots)?.alert;
  if (!slot) return null;
  return createPortal(children, slot);
}

export function WorkbenchEmpty(props: Omit<EmptyProps, "type">) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty type="page" {...props} />
    </div>
  );
}

export function WorkbenchSkeleton({
  actions,
  subject = <Skeleton aria-hidden height="auto" radius={0} />,
  children,
}: {
  actions?: ReactNode;
  subject?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Workbench title={m.ui_page_loading()}>
      {actions ? <ShellActions>{actions}</ShellActions> : null}
      <WorkbenchInspector>{children}</WorkbenchInspector>
      <WorkbenchFooter label={m.ui_page_loading()}>
        <StepperSkeleton />
      </WorkbenchFooter>
      <div aria-busy="true" className="flex min-h-0 flex-1">
        <output aria-live="polite" className="sr-only">
          {m.ui_page_loading()}
        </output>
        {subject}
      </div>
    </Workbench>
  );
}
