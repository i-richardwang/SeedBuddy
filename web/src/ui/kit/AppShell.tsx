import { ArrowLeft, ChevronDown, PanelLeft } from "lucide-react";
import {
  createContext,
  type ReactNode,
  use,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { m } from "../../paraglide/messages";
import { ActionIcon } from "./ActionIcon";
import { Avatar } from "./Avatar";
import { CloseButton } from "./CloseButton";
import { cn } from "./cn";
import { DraggablePanel } from "./DraggablePanel";
import { Drawer } from "./Drawer";
import { type DropdownItem, DropdownMenu } from "./DropdownMenu";
import { Flexbox } from "./Flex";
import { Icon } from "./Icon";
import { useIsCompact } from "./mediaQuery";
import { TooltipGroup } from "./Tooltip";

interface AppShellState {
  closeNavigation: () => void;
}

const AppShellContext = createContext<AppShellState | null>(null);

export function useAppShell(): AppShellState {
  const value = use(AppShellContext);
  if (!value) throw new Error("useAppShell must be used within AppShell");
  return value;
}

export interface AppShellLinkProps {
  "aria-label"?: string;
  children: ReactNode;
  className: string;
  href: string;
  onClick: () => void;
}

export function AppShellTrail({
  back,
  renderLink,
  title,
}: {
  back: { href: string; label: string };
  renderLink: (props: AppShellLinkProps) => ReactNode;
  title: string;
}) {
  const shell = useAppShell();
  return (
    <nav aria-label={m.ui_breadcrumb_label()} className="ui-app-shell-trail">
      {renderLink({
        children: (
          <>
            <Icon icon={ArrowLeft} size={16} />
            <span>{back.label}</span>
          </>
        ),
        className: "ui-app-shell-trail-back",
        href: back.href,
        onClick: shell.closeNavigation,
      })}
      <span aria-hidden className="ui-app-shell-trail-divider" />
      <span aria-current="page" className="ui-app-shell-trail-page">
        {title}
      </span>
    </nav>
  );
}

export function AppShellAccount({
  items,
  label,
  name,
}: {
  items: DropdownItem[];
  label: string;
  name: string;
}) {
  return (
    <DropdownMenu items={items}>
      <button aria-label={label} className="ui-app-shell-account" type="button">
        <Avatar name={name} />
        <span className="ui-app-shell-account-name">{name}</span>
        <Icon
          className="ui-app-shell-account-chevron"
          icon={ChevronDown}
          size={14}
        />
      </button>
    </DropdownMenu>
  );
}

interface AppShellProps {
  className?: string;
  breadcrumb: ReactNode;
  children: ReactNode;
  /** Ignored in compact (drawer) mode. */
  collapsed: boolean;
  footer: ReactNode;
  header: ReactNode;
  navigation: ReactNode;
  onCollapsedChange: (collapsed: boolean) => void;
  tools: ReactNode;
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function AppShellFlush({ children }: { children: ReactNode }) {
  return <div className="ui-app-shell-flush">{children}</div>;
}

const SIDEBAR_WIDTH = { default: 240, min: 240, max: 400 };
const TOGGLE_HOTKEY = "mod+b";

export function AppShell({
  breadcrumb,
  children,
  className,
  collapsed,
  footer,
  header,
  navigation,
  onCollapsedChange,
  tools,
}: AppShellProps) {
  const mainId = `app-main-${useId().replaceAll(":", "")}`;
  const shellRef = useRef<HTMLDivElement>(null);
  const isCompact = useIsCompact();
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Restrict the main focus ring to skip-link activations.
  const [skippedToMain, setSkippedToMain] = useState(false);
  const hidden = collapsed && !isCompact;

  const closeNavigation = () => setDrawerOpen(false);
  const toggleNavigation = () => {
    if (isCompact) {
      setDrawerOpen((open) => !open);
      return;
    }
    onCollapsedChange(!collapsed);
  };
  const toggleRef = useRef(toggleNavigation);
  useEffect(() => {
    toggleRef.current = toggleNavigation;
  });

  useEffect(() => {
    const node = shellRef.current;
    if (!node) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "b" ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey
      ) {
        return;
      }
      if (event.repeat || isTypingTarget(event.target)) return;
      if (!node.contains(event.target as Node)) return;
      event.preventDefault();
      toggleRef.current();
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const toggle = (
    <ActionIcon
      icon={PanelLeft}
      size="header"
      title={
        isCompact
          ? m.ui_shell_open_navigation()
          : hidden
            ? m.ui_shell_expand()
            : m.ui_shell_collapse()
      }
      tooltipProps={
        isCompact
          ? { placement: "bottom" }
          : { hotkey: TOGGLE_HOTKEY, placement: "bottom" }
      }
      onClick={toggleNavigation}
    />
  );

  const sidebar = (
    <AppShellContext value={{ closeNavigation }}>
      <TooltipGroup>
        <div className="ui-app-shell-sidebar-header">
          <div className="ui-app-shell-sidebar-header-main">{header}</div>
          {isCompact ? (
            <CloseButton onClick={closeNavigation} />
          ) : (
            <span className="ui-app-shell-sidebar-toggle">{toggle}</span>
          )}
        </div>
        <div className="ui-app-shell-nav-slot">{navigation}</div>
        <div className="ui-app-shell-sidebar-footer">{footer}</div>
      </TooltipGroup>
    </AppShellContext>
  );

  return (
    <div
      className={cn("ui-app-shell", className)}
      data-sidebar={hidden || isCompact ? "hidden" : "shown"}
      ref={shellRef}
    >
      <a
        className="ui-app-shell-skip-link"
        href={`#${mainId}`}
        onClick={(event) => {
          event.preventDefault();
          setSkippedToMain(true);
          document.getElementById(mainId)?.focus();
        }}
      >
        {m.ui_shell_skip_to_content()}
      </a>
      {isCompact ? (
        <Drawer
          aria-label={m.ui_nav_label()}
          flush
          open={drawerOpen}
          placement="left"
          width={280}
          onClose={closeNavigation}
        >
          <Flexbox className="ui-app-shell-drawer" height="100%">
            {sidebar}
          </Flexbox>
        </Drawer>
      ) : (
        <DraggablePanel
          aria-label={m.ui_shell_sidebar()}
          border={false}
          className="ui-app-shell-sidebar"
          defaultWidth={SIDEBAR_WIDTH.default}
          expand={!hidden}
          maxWidth={SIDEBAR_WIDTH.max}
          minWidth={SIDEBAR_WIDTH.min}
          placement="left"
        >
          {sidebar}
        </DraggablePanel>
      )}
      <div className="ui-app-shell-workspace">
        <header
          className="ui-app-shell-topbar"
          data-toggle={hidden || isCompact ? "" : undefined}
        >
          <TooltipGroup>
            {hidden || isCompact ? toggle : null}
            <div className="ui-app-shell-topbar-main">{breadcrumb}</div>
            <div className="ui-app-shell-tools">{tools}</div>
          </TooltipGroup>
        </header>
        <main
          className="ui-app-shell-main"
          data-skip-target={skippedToMain || undefined}
          id={mainId}
          tabIndex={-1}
          onBlur={(event) => {
            if (event.target === event.currentTarget) setSkippedToMain(false);
          }}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
