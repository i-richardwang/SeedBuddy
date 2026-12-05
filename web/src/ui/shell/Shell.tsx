import {
  defaultParseSearch,
  Link,
  useRouterState,
} from "@tanstack/react-router";
import {
  Beaker,
  Camera,
  CircleUser,
  FlaskConical,
  KeyRound,
  Network,
  Server,
  Users,
} from "lucide-react";
import { createContext, type ReactNode, use, useState } from "react";
import { createPortal } from "react-dom";

import { isAdmin, type WorkbenchUser } from "../../domain/auth/schema";
import { m } from "../../paraglide/messages";
import {
  AppNav,
  type AppNavGroup,
  type AppNavItem,
  type AppNavLinkProps,
  matchesNavPath,
} from "../kit/AppNav";
import {
  AppShell,
  type AppShellLinkProps,
  AppShellTrail,
} from "../kit/AppShell";
import {
  Breadcrumb,
  type BreadcrumbItem,
  type BreadcrumbLinkProps,
} from "../kit/Breadcrumb";
import { Button } from "../kit/Button";
import { StatusDot } from "../kit/Status";
import { ColorSchemeMenu } from "../preferences";
import { useCrumbs } from "./crumbs";

const HOME = "/experiments";

interface ShellStatus {
  onlineWorkers: number;
  busyTrainingWorkers: number;
  queuedInference: number;
  failedInference: number;
  activeTrainingRuns: number;
  pendingAiImages: number;
  unplacedPhotos: number;
}

function places(status: ShellStatus): AppNavItem[] {
  return [
    { href: HOME, icon: FlaskConical, label: m.experiments_label() },
    {
      href: "/models",
      count: status.pendingAiImages,
      icon: Network,
      label: m.models_label(),
    },
  ];
}

function experimentGroup(
  experiments: { id: string; name: string }[],
): AppNavGroup {
  return {
    key: "experiments",
    label: m.experiments_label(),
    empty: m.experiments_empty(),
    items: experiments.map((experiment) => ({
      href: `/experiments/${experiment.id}`,
      icon: Beaker,
      label: experiment.name,
    })),
  };
}

function settingsPlaces(user: WorkbenchUser): AppNavItem[] {
  const items: AppNavItem[] = [
    { href: "/account", icon: CircleUser, label: m.account_label() },
    { href: "/integrations", icon: KeyRound, label: m.integrations_label() },
    { href: "/workers", icon: Server, label: m.workers_label() },
  ];
  if (isAdmin(user)) {
    items.push({ href: "/users", icon: Users, label: m.users_label() });
  }
  return items;
}

// Use exact matching so ancestor breadcrumb links do not receive aria-current="page", and split query strings for TanStack Router.
const routerLink = ({
  href,
  ...props
}: AppShellLinkProps | AppNavLinkProps | BreadcrumbLinkProps) => {
  const query = href.indexOf("?");
  return (
    <Link
      {...props}
      to={query === -1 ? href : href.slice(0, query)}
      search={query === -1 ? undefined : defaultParseSearch(href.slice(query))}
      activeOptions={{ exact: true }}
    />
  );
};

const TopBarSlots = createContext<{
  actions: HTMLElement | null;
  inspector: HTMLElement | null;
  trail: HTMLElement | null;
}>({ actions: null, inspector: null, trail: null });

const InspectorFold = createContext<{
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
}>({ collapsed: false, onCollapsedChange: () => {} });

export function useInspectorFold() {
  return use(InspectorFold);
}

export function ShellActions({ children }: { children: ReactNode }) {
  const slot = use(TopBarSlots).actions;
  if (!slot) return null;
  return createPortal(children, slot);
}

export function ShellInspectorToggle({ children }: { children: ReactNode }) {
  const slot = use(TopBarSlots).inspector;
  if (!slot) return null;
  return createPortal(children, slot);
}

export function ShellTrail({ status }: { status?: ReactNode }) {
  const slot = use(TopBarSlots).trail;
  if (!slot) return null;
  return createPortal(
    <>
      <Trail />
      {status}
    </>,
    slot,
  );
}

export function Shell({
  children,
  status,
  account,
  experiments,
  user,
  collapsed,
  onCollapsedChange,
  inspectorCollapsed,
  onInspectorCollapsedChange,
}: {
  children: ReactNode;
  status: ShellStatus;
  account: ReactNode;
  experiments: { id: string; name: string }[];
  user: WorkbenchUser;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  inspectorCollapsed: boolean;
  onInspectorCollapsedChange: (collapsed: boolean) => void;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const {
    onlineWorkers,
    busyTrainingWorkers,
    failedInference,
    queuedInference,
  } = status;
  const blocked = busyTrainingWorkers >= onlineWorkers;
  const compute =
    onlineWorkers > 0 && blocked
      ? m.compute_training_paused()
      : busyTrainingWorkers > 0
        ? m.compute_status({
            online: onlineWorkers,
            training: busyTrainingWorkers,
          })
        : m.compute_online({ online: onlineWorkers });
  const computeDetail =
    queuedInference > 0 || failedInference > 0
      ? [
          compute,
          m.compute_tasks({ queued: queuedInference, failed: failedInference }),
        ].join(" · ")
      : compute;
  const computeTone =
    failedInference || (blocked && queuedInference)
      ? "warning"
      : onlineWorkers
        ? busyTrainingWorkers
          ? "info"
          : "success"
        : "neutral";
  const settings = settingsPlaces(user);
  const inSettings = settings.some((item) =>
    matchesNavPath(pathname, item.href),
  );
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  const [inspectorSlot, setInspectorSlot] = useState<HTMLDivElement | null>(
    null,
  );
  const [trailSlot, setTrailSlot] = useState<HTMLDivElement | null>(null);

  return (
    <TopBarSlots
      value={{
        actions: actionsSlot,
        inspector: inspectorSlot,
        trail: trailSlot,
      }}
    >
      <InspectorFold
        value={{
          collapsed: inspectorCollapsed,
          onCollapsedChange: onInspectorCollapsedChange,
        }}
      >
        <AppShell
          className="isolate"
          collapsed={collapsed}
          onCollapsedChange={onCollapsedChange}
          header={
            inSettings ? (
              <AppShellTrail
                home={{ href: HOME, label: m.nav_home() }}
                title={m.nav_settings()}
                renderLink={routerLink}
              />
            ) : (
              account
            )
          }
          navigation={
            <AppNav
              items={inSettings ? settings : places(status)}
              secondary={
                inSettings
                  ? []
                  : [
                      {
                        href: "/photos",
                        icon: Camera,
                        label: m.photo_inbox(),
                        count: status.unplacedPhotos,
                      },
                    ]
              }
              groups={inSettings ? [] : [experimentGroup(experiments)]}
              pathname={pathname}
              renderLink={routerLink}
            />
          }
          footer={
            <>
              <Button
                type="text"
                size="small"
                title={computeDetail}
                aria-label={computeDetail}
                className="min-w-0"
                render={<Link to="/workers" />}
              >
                <StatusDot tone={computeTone} label={compute} />
                {collapsed ? null : <span className="truncate">{compute}</span>}
              </Button>
              <ColorSchemeMenu size="middle" />
            </>
          }
          breadcrumb={<div ref={setTrailSlot} className="contents" />}
          tools={
            <>
              <div ref={setActionsSlot} className="contents" />
              <div ref={setInspectorSlot} className="contents" />
            </>
          }
        >
          {children}
        </AppShell>
      </InspectorFold>
    </TopBarSlots>
  );
}

function Trail() {
  const crumbs = useCrumbs();
  if (crumbs.length < 2) return null;
  const items: BreadcrumbItem[] = crumbs.map((crumb, index) => ({
    href: index === crumbs.length - 1 ? undefined : crumb.href,
    label: crumb.label,
  }));
  return <Breadcrumb items={items} renderLink={routerLink} />;
}
