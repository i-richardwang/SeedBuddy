import { Collapsible } from "@base-ui/react/collapsible";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { m } from "../../paraglide/messages";
import { ActionIcon } from "./ActionIcon";
import { CloseButton } from "./CloseButton";
import { DraggablePanel } from "./DraggablePanel";
import { Drawer } from "./Drawer";
import { Icon } from "./Icon";
import { useIsCompact } from "./mediaQuery";
import { Skeleton } from "./Skeleton";

const WIDTH = { default: 360, min: 300, max: 600 };

/** A secondary view that temporarily takes over the panel body; Back returns to the sections underneath. */
interface SidePanelView {
  content: ReactNode;
  onBack: () => void;
  /** Keeps the subject interactive above the compact preview sheet. */
  previewing?: boolean;
  title: string;
}

export function SidePanel({
  children,
  onClose,
  open,
  title,
  view,
}: {
  children: ReactNode;
  onClose: () => void;
  open: boolean;
  title: string;
  view?: SidePanelView | null;
}) {
  const compact = useIsCompact();
  const header =
    view || compact ? (
      <header className="ui-side-panel-header">
        {view ? (
          <ActionIcon
            className="ui-side-panel-back"
            icon={ArrowLeft}
            size="header"
            title={m.ui_back()}
            tooltipProps={{ placement: "bottom" }}
            onClick={view.onBack}
          />
        ) : null}
        <h2 className="ui-side-panel-title">{view?.title ?? title}</h2>
        {compact ? <CloseButton onClick={onClose} /> : null}
      </header>
    ) : null;

  // The sections stay mounted under a view so their state survives the round trip.
  const body = (
    <>
      {header}
      <div className="ui-side-panel-body" hidden={Boolean(view)}>
        <div className="ui-side-panel-stack">{children}</div>
      </div>
      {view ? <div className="ui-side-panel-body">{view.content}</div> : null}
    </>
  );

  if (compact) {
    return (
      <Drawer
        aria-label={view?.title ?? title}
        flush
        open={open}
        previewing={view?.previewing}
        width={WIDTH.default}
        onClose={onClose}
      >
        {body}
      </Drawer>
    );
  }
  return (
    <DraggablePanel
      aria-label={view?.title ?? title}
      defaultWidth={WIDTH.default}
      expand={open}
      maxWidth={WIDTH.max}
      minWidth={WIDTH.min}
    >
      {body}
    </DraggablePanel>
  );
}

interface SidePanelSectionProps {
  badge?: ReactNode;
  children: ReactNode;
  collapsible?: boolean;
  onOpenChange?: (open: boolean) => void;
  open?: boolean;
  title?: ReactNode;
}

export function SidePanelSection({
  badge,
  children,
  collapsible,
  onOpenChange,
  open,
  title,
}: SidePanelSectionProps) {
  if (!collapsible) {
    return (
      <section className="ui-side-panel-section">
        {title != null ? (
          <header className="ui-side-panel-section-header">
            <h2 className="ui-side-panel-section-title">{title}</h2>
            {badge != null ? (
              <span className="ui-side-panel-section-badge">{badge}</span>
            ) : null}
          </header>
        ) : null}
        {children}
      </section>
    );
  }

  return (
    <Collapsible.Root
      className="ui-side-panel-section ui-side-panel-section-collapsible"
      open={open}
      onOpenChange={onOpenChange}
      render={<section />}
    >
      <h2 className="ui-side-panel-section-heading">
        <Collapsible.Trigger className="ui-side-panel-section-trigger">
          <span className="ui-side-panel-section-title">{title}</span>
          {badge != null ? (
            <span className="ui-side-panel-section-badge">{badge}</span>
          ) : null}
          <Icon
            aria-hidden
            className="ui-side-panel-section-indicator"
            icon={ChevronRight}
            size={14}
          />
        </Collapsible.Trigger>
      </h2>
      <Collapsible.Panel className="ui-side-panel-section-panel">
        <div className="ui-side-panel-section-body">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

export function SidePanelSectionSkeleton({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <div aria-hidden className="ui-side-panel-section">
      <Skeleton.Text size="xs" width="4em" />
      {children}
    </div>
  );
}
