import { expect, spyOn, test } from "bun:test";
import { eq } from "drizzle-orm";

import { Route as ApiMcpRoute } from "../../../routes/api.mcp";
import { Route as HealthzRoute } from "../../../routes/healthz";
import { Route as LoginRoute } from "../../../routes/login";
import * as dbClient from "../../infra/db/client";
import { users } from "../../infra/db/schema";
import { sessionHeaders, signInAs, TEST_PASSWORD } from "../../testing/auth";
import * as mcpServer from "../mcp/server";
import { readSession, redirect } from "./session";

type LoginGet = (context: {
  request: Request;
  next: () => Response;
}) => Promise<Response>;

function loginGet(): LoginGet {
  const handlers = LoginRoute.options.server?.handlers as
    { GET?: LoginGet } | undefined;
  if (!handlers?.GET) throw new Error("login route has no GET handler");
  return handlers.GET;
}

test("document redirects use a relative Location", () => {
  const response = redirect("/login?returnTo=%2Fworkers");
  expect(response.status).toBe(303);
  expect(response.headers.get("Location")).toBe("/login?returnTo=%2Fworkers");
});

test("a request without a session has no account", async () => {
  expect(await readSession(new Headers())).toBeNull();
  expect(await readSession(new Headers({ cookie: "seedbuddy=1" }))).toBeNull();
});

test("signing in yields a session that resolves to the account", async () => {
  const { user, headers } = await signInAs("member");
  expect(await readSession(headers)).toEqual({
    id: user.id,
    name: user.name,
    email: user.email,
    role: "member",
  });
  await expect(sessionHeaders(user.email, "not-the-password")).rejects.toThrow(
    "Sign-in refused: 401",
  );
});

test("the sign-in page renders for visitors and redirects signed-in users", async () => {
  const request = (cookie?: string) =>
    new Request(
      "http://example.invalid/login?returnTo=%2Fworkers%3Fworkers%3Donline",
      {
        headers: cookie === undefined ? {} : { cookie },
      },
    );
  const visitor = await loginGet()({
    request: request(),
    next: () => new Response("page"),
  });
  expect(await visitor.text()).toBe("page");

  const { headers } = await signInAs("member");
  const signedIn = await loginGet()({
    request: request(headers.get("cookie")!),
    next: () => new Response("page"),
  });
  expect(signedIn.status).toBe(303);
  expect(signedIn.headers.get("Location")).toBe("/workers?workers=online");
  expect(TEST_PASSWORD.length).toBeGreaterThanOrEqual(12);
});

test("readSession treats a banned account as unauthenticated even with a live session row", async () => {
  const { user, headers } = await signInAs("member");
  const db = await dbClient.database();
  await db.update(users).set({ banned: true }).where(eq(users.id, user.id));
  expect(await readSession(headers)).toBeNull();
});

test("healthz logs failures and returns a sanitized 503 response", async () => {
  const handlers = HealthzRoute.options.server?.handlers as {
    GET: () => Promise<Response>;
  };
  const dbSpy = spyOn(dbClient, "database").mockRejectedValueOnce(
    new Error("secret database host detail"),
  );
  const logSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await handlers.GET();
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("unavailable");
    expect(logSpy).toHaveBeenCalledTimes(1);
  } finally {
    dbSpy.mockRestore();
    logSpy.mockRestore();
  }
});

test("api.mcp wraps unexpected errors in apiResponse", async () => {
  const handlers = ApiMcpRoute.options.server?.handlers as {
    ANY: (context: { request: Request }) => Promise<Response>;
  };
  const mcpSpy = spyOn(mcpServer, "serveMcp").mockRejectedValueOnce(
    new Error("internal mcp crash"),
  );
  const logSpy = spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await handlers.ANY({
      request: new Request("http://localhost/api/mcp", { method: "POST" }),
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { code: "internal_error", message: "Internal error" },
    });
    expect(logSpy).toHaveBeenCalledTimes(1);
  } finally {
    mcpSpy.mockRestore();
    logSpy.mockRestore();
  }
});
