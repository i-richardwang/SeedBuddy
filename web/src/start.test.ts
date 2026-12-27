import { expect, test } from "bun:test";

import { startInstance } from "./start";

/** Routes that answer without a browser session, by what they check instead. */
const OPEN_ROUTES = {
  nothing: [
    "/healthz",
    "/login",
    "/worker-package.json",
    "/worker-package/$filename",
    "/.well-known/$",
  ],
  "sign-in itself": ["/api/auth/$"],
  "an API key or OAuth token": [
    "/api/agent/$operation",
    "/api/agent/model-uploads/$uploadId/weights",
    "/api/agent/operations",
    "/api/images",
    "/api/images/$digest",
    "/api/mcp",
    "/api/transfer/models/$model",
  ],
  "a browser session checked inside personal-worker.ts (JSON 401/412)": [
    "/api/personal-workers",
  ],
  "a Worker token": [
    "/api/worker/heartbeat",
    "/api/worker/inference/claim",
    "/api/worker/inference/claims/$versionId/$digest/fail",
    "/api/worker/inference/images/$digest",
    "/api/worker/inference/model-versions/$versionId/weights",
    "/api/worker/inference/results/$versionId/$digest",
    "/api/worker/ready",
    "/api/worker/training/claim",
    "/api/worker/training/runs/$runId/artifact",
    "/api/worker/training/runs/$runId/artifact-parts",
    "/api/worker/training/runs/$runId/epochs",
    "/api/worker/training/runs/$runId/fail",
    "/api/worker/training/runs/$runId/images/$digest",
    "/api/worker/training/runs/$runId/phase",
    "/api/worker/training/runs/$runId/snapshot",
  ],
};

async function declaredRoutes(): Promise<string[]> {
  const routes: string[] = [];
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({
    cwd: `${import.meta.dir}/routes`,
    dot: true,
  })) {
    if (file === "__root.tsx") continue;
    const source = await Bun.file(`${import.meta.dir}/routes/${file}`).text();
    const id = /createFileRoute\(\s*"([^"]+)"/.exec(source)?.[1];
    expect(id, `${file} declares its route`).toBeDefined();
    routes.push(id!);
  }
  return routes.sort();
}

/** The address a visitor would ask for: no layout segment, and a value for each parameter. */
const addressOf = (route: string) =>
  route
    .replace(/^\/_workbench/, "")
    .replace(/\$\w*/g, "sample")
    .replace(/(?<=.)\/$/, "") || "/";

type Guard = (call: {
  request: Request;
  pathname: string;
  handlerType: "router" | "serverFn";
  next: () => string;
}) => Promise<string | Response>;

/** Runs the server's own session check on a request that carries no credentials. */
async function visit(
  pathname: string,
  handlerType: "router" | "serverFn" = "router",
) {
  const { requestMiddleware } = await startInstance.getOptions();
  const guard = requestMiddleware!.at(-1)!.options.server as unknown as Guard;
  const answer = await guard({
    request: new Request(`http://localhost${pathname}`),
    pathname,
    handlerType,
    next: () => "open",
  });
  return answer instanceof Response ? answer.status : answer;
}

test("every route asks for a browser session unless it is listed as open", async () => {
  const open = new Set(Object.values(OPEN_ROUTES).flat());
  const routes = await declaredRoutes();
  expect(routes.length).toBeGreaterThan(open.size);
  expect([...open].filter((route) => !routes.includes(route))).toEqual([]);
  for (const route of routes) {
    const address = addressOf(route);
    expect(await visit(address), route).toBe(
      open.has(route) ? "open" : address.startsWith("/api/") ? 401 : 303,
    );
  }
});

test("an unknown API address and a Server Function call are refused without a session", async () => {
  for (const address of [
    "/api/unknown",
    "/api/workers",
    "/api/imagesets",
    "/api/mcp/tools",
  ])
    expect(await visit(address), address).toBe(401);
  expect(await visit("/_serverFn/sample", "serverFn")).toBe(401);
});
