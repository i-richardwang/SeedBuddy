import { createFileRoute } from "@tanstack/react-router";

import { auth } from "../server/auth/public";

const BLOCKED_AUTH_PREFIXES = ["/api/auth/admin", "/api/auth/api-key"];

function isBlockedAuthPath(request: Request): boolean {
  let pathname: string;
  try {
    pathname = new URL(
      decodeURIComponent(new URL(request.url).pathname),
      "http://localhost",
    ).pathname;
  } catch {
    return true;
  }
  const normalized = pathname.replace(/\/+/g, "/").toLowerCase();
  return BLOCKED_AUTH_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

async function handleAuthRequest({ request }: { request: Request }) {
  if (isBlockedAuthPath(request)) {
    return new Response("Not found", { status: 404 });
  }
  return (await auth()).handler(request);
}

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: handleAuthRequest,
      POST: handleAuthRequest,
    },
  },
});
