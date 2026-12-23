import { createFileRoute, Outlet, useRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { type ReactNode, useState } from "react";

import { SignedInUser } from "../features/account/SignedInUser";
import { getExperimentNames } from "../functions/experiments";
import { getSession } from "../functions/session";
import { getWorkbenchStatus } from "../functions/workers";
import { m } from "../paraglide/messages";
import { errorMessage } from "../ui/errors";
import {
  useRefreshOnChange,
  useRefreshOnReturn,
} from "../ui/hooks/useRefreshOnChange";
import { Alert } from "../ui/kit/Alert";
import { Button } from "../ui/kit/Button";
import { RouteNotice } from "../ui/RouteNotice";
import { Shell } from "../ui/shell/Shell";

// Persisted in cookies so SSR matches the client's collapsed panel state on first paint.
const NAV_COOKIE = "seedbuddy_nav";
const INSPECTOR_COOKIE = "seedbuddy_inspector";

const readCollapsed = createIsomorphicFn()
  .server((cookie: string) => getCookie(cookie) === "collapsed")
  .client((cookie: string) =>
    document.cookie.split("; ").includes(`${cookie}=collapsed`),
  );

function writeCollapsed(cookie: string, collapsed: boolean) {
  // biome-ignore lint/suspicious/noDocumentCookie: the next request's server render reads it, so the write is synchronous
  document.cookie = `${cookie}=${collapsed ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
}

export const Route = createFileRoute("/_workbench")({
  beforeLoad: () => ({
    navCollapsed: readCollapsed(NAV_COOKIE),
    inspectorCollapsed: readCollapsed(INSPECTOR_COOKIE),
  }),
  loader: async () => {
    const [{ user }, experiments, status] = await Promise.all([
      getSession(),
      getExperimentNames(),
      getWorkbenchStatus().catch((error) => {
        if (error instanceof Response) throw error;
        return null;
      }),
    ]);
    return { user, experiments, status };
  },
  component: WorkbenchLayout,
  notFoundComponent: WorkbenchNotFound,
  errorComponent: WorkbenchError,
});

function WorkbenchLayout() {
  return (
    <WorkbenchShell>
      <Outlet />
    </WorkbenchShell>
  );
}

function WorkbenchNotFound() {
  return (
    <WorkbenchShell>
      <RouteNotice title={m.not_found()} />
    </WorkbenchShell>
  );
}

function WorkbenchError({ error }: { error: Error }) {
  const router = useRouter();
  return (
    <WorkbenchShell>
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="w-full max-w-lg">
          <Alert
            type="error"
            title={m.workbench_not_loaded()}
            detail={errorMessage(error)}
            action={
              <Button onClick={() => void router.invalidate()}>
                {m.retry_action()}
              </Button>
            }
          />
        </div>
      </div>
    </WorkbenchShell>
  );
}

function WorkbenchShell({ children }: { children: ReactNode }) {
  const { navCollapsed, inspectorCollapsed } = Route.useRouteContext();
  const workbench = Route.useMatch({ select: (match) => match.loaderData });
  const [collapsed, setCollapsed] = useState(navCollapsed);
  const [inspectorFolded, setInspectorFolded] = useState(inspectorCollapsed);
  useRefreshOnReturn();
  useRefreshOnChange(
    async () => JSON.stringify(await getWorkbenchStatus()),
    JSON.stringify(workbench?.status),
    30_000,
    !!workbench,
  );
  if (!workbench) return children;
  const { user, experiments } = workbench;
  return (
    <Shell
      status={workbench.status}
      user={user}
      account={<SignedInUser user={user} />}
      experiments={experiments}
      collapsed={collapsed}
      onCollapsedChange={(next) => {
        setCollapsed(next);
        writeCollapsed(NAV_COOKIE, next);
      }}
      inspectorCollapsed={inspectorFolded}
      onInspectorCollapsedChange={(next) => {
        setInspectorFolded(next);
        writeCollapsed(INSPECTOR_COOKIE, next);
      }}
    >
      {children}
    </Shell>
  );
}
