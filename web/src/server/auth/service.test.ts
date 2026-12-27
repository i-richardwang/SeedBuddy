import { describe, expect, test } from "bun:test";

import { Route as AuthRoute } from "../../routes/api.auth.$";
import { sessionHeaders, signInAs, TEST_PASSWORD } from "../testing/auth";
import { readSession } from "../transport/http/session";
import { auth } from "./service";

type AuthHandler = (context: { request: Request }) => Promise<Response>;
function authHandlers() {
  return AuthRoute.options.server?.handlers as {
    GET: AuthHandler;
    POST: AuthHandler;
  };
}

describe("auth HTTP surface", () => {
  test("blocks direct HTTP access to Better Auth admin and api-key routes", async () => {
    const { GET, POST } = authHandlers();
    const blocked = [
      ["POST", "/api/auth/admin/set-role"],
      ["POST", "/api/auth/admin/set-user-password"],
      ["POST", "/api/auth/admin/impersonate-user"],
      ["POST", "/api/auth/api-key/create"],
      ["POST", "/api/auth/api-key/update"],
      ["GET", "/api/auth/admin/list-users"],
      ["POST", "/api/auth//admin/set-role"],
      ["POST", "/api/auth/%61dmin/set-role"],
      ["POST", "/api/auth/x/%2e%2e/api-key/create"],
      ["POST", "/api/auth/API-KEY/create"],
    ] as const;
    for (const [method, path] of blocked) {
      const request = new Request(`http://localhost${path}`, {
        method,
        headers: { "content-type": "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      const response = await (method === "GET" ? GET : POST)({ request });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });

  test("preserves sign-in, sign-out, change-password, and oauth2 endpoints", async () => {
    const { POST } = authHandlers();
    const { user, headers } = await signInAs("member");
    const signIn = await POST({
      request: new Request(
        `${process.env.BETTER_AUTH_URL}/api/auth/sign-in/email`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: user.email, password: TEST_PASSWORD }),
        },
      ),
    });
    expect(signIn.status).toBe(200);

    const changePassword = await POST({
      request: new Request(
        `${process.env.BETTER_AUTH_URL}/api/auth/change-password`,
        {
          method: "POST",
          headers: new Headers([
            ...headers,
            ["content-type", "application/json"],
          ]),
          body: JSON.stringify({
            currentPassword: "wrong-password",
            newPassword: "new-correct-horse-battery",
          }),
        },
      ),
    });
    expect(changePassword.status).not.toBe(404);

    const signOut = await POST({
      request: new Request(`${process.env.BETTER_AUTH_URL}/api/auth/sign-out`, {
        method: "POST",
        headers,
      }),
    });
    expect(signOut.status).toBe(200);

    const oauthToken = await POST({
      request: new Request(
        `${process.env.BETTER_AUTH_URL}/api/auth/oauth2/token`,
        {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "grant_type=client_credentials",
        },
      ),
    });
    expect(oauthToken.status).not.toBe(404);
  });

  test("strips impersonate from the admin role", async () => {
    const instance = await auth();
    const allowed = await instance.api.userHasPermission({
      body: { role: "admin", permissions: { user: ["impersonate"] } },
    });
    expect(allowed.success).toBe(false);
    const manage = await instance.api.userHasPermission({
      body: { role: "admin", permissions: { user: ["create"] } },
    });
    expect(manage.success).toBe(true);
  });
});

describe("personal account", () => {
  test("a user changes their own password and revokes other sessions", async () => {
    const { user, headers } = await signInAs("member");
    const otherSession = await sessionHeaders(user.email, TEST_PASSWORD);
    const nextPassword = "new-correct-horse-battery";

    const response = await (
      await auth()
    ).api.changePassword({
      headers,
      asResponse: true,
      body: {
        currentPassword: TEST_PASSWORD,
        newPassword: nextPassword,
        revokeOtherSessions: true,
      },
    });
    const currentSession = new Headers({
      cookie: response.headers
        .getSetCookie()
        .map((entry) => entry.split(";", 1)[0]!)
        .join("; "),
    });

    expect((await readSession(currentSession))?.id).toBe(user.id);
    expect(await readSession(otherSession)).toBeNull();
    await expect(sessionHeaders(user.email, TEST_PASSWORD)).rejects.toThrow(
      "Sign-in refused",
    );
    expect(
      (await readSession(await sessionHeaders(user.email, nextPassword)))?.id,
    ).toBe(user.id);
  });
});

test("a CIMD public client completes OAuth through the pinned HTTPS transport", async () => {
  // Isolate built-in network mocks from the auth server and other tests.
  const setup = new URL("../../../test/setup.ts", import.meta.url).pathname;
  const fixtures = new URL("../testing/auth.ts", import.meta.url).pathname;
  const annotation = new URL("../transport/mcp/server.ts", import.meta.url)
    .pathname;
  const requests = new URL("../testing/mcp.ts", import.meta.url).pathname;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
      import assert from "node:assert/strict";
      import { mock } from "bun:test";
      import { EventEmitter } from "node:events";
      import { Readable } from "node:stream";
      // Load built-ins before replacing their exports in Bun's eval runtime.
      await import("node:dns/promises");
      await import("node:https");
      const clientId = "https://client.example/oauth/client.json";
      const address = { address: "93.184.216.34", family: 4 };
      let connections = 0;
      mock.module("node:dns/promises", () => ({
        lookup: async (hostname, options) => {
          assert.equal(options.all, true);
          assert.equal(options.verbatim, true);
          return hostname === "private.example"
            ? [address, { address: "127.0.0.1", family: 4 }]
            : [address, { address: "2606:4700::1111", family: 6 }];
        },
      }));
      mock.module("node:https", () => ({
        request: (url, options, respond) => {
          connections++;
          assert.equal(url.href, clientId);
          assert.equal(options.method, "GET");
          assert.equal(options.agent, false);
          assert.equal(options.headers.host, "client.example");
          assert.equal(options.servername, "client.example");
          // Automatic family selection asks for all addresses; older runtimes
          // use the scalar callback. Both must pin the one validated address.
          options.lookup(url.hostname, { all: true }, (error, addresses) => {
            assert.equal(error, null);
            assert.deepEqual(addresses, [address]);
          });
          options.lookup(url.hostname, { all: false }, (error, ip, family) => {
            assert.equal(error, null);
            assert.equal(ip, address.address);
            assert.equal(family, address.family);
          });
          const outgoing = new EventEmitter();
          outgoing.end = () => {
            const response = Readable.from([Buffer.from(JSON.stringify({
              client_id: clientId,
              client_name: "CIMD test client",
              application_type: "native",
              redirect_uris: ["http://127.0.0.1/callback"],
              token_endpoint_auth_method: "none",
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
            }))]);
            response.statusCode = 200;
            response.statusMessage = "OK";
            response.headers = { "content-type": "application/json" };
            respond(response);
          };
          return outgoing;
        },
      }));
      const { fetchClientMetadataResource } = await import("@better-auth/cimd/node");
      await assert.rejects(
        fetchClientMetadataResource("https://private.example/client.json"),
        /public-routable/,
      );
      assert.equal(connections, 0, "all DNS answers must pass before connecting");
      assert.equal((await fetchClientMetadataResource(clientId)).status, 200);
      connections = 0;
      await import(${JSON.stringify(setup)});
      const { signInAs, authorizeMcpClient } = await import(${JSON.stringify(fixtures)});
      const { serveMcp } = await import(${JSON.stringify(annotation)});
      const { modernRequest } = await import(${JSON.stringify(requests)});
      const { headers } = await signInAs("member");
      const { accessToken } = await authorizeMcpClient(headers, {
        scope: "annotation", clientId,
      });
      assert.ok(connections > 0, "CIMD must fetch through the configured transport");
      const response = await serveMcp(modernRequest(
        process.env.BETTER_AUTH_URL + "/api/mcp",
        "tools/list", undefined, accessToken,
      ));
      assert.equal(response.status, 200, await response.text());
      process.exit(0);
      `,
    ],
    {
      env: { ...process.env, NODE_ENV: "test" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [status, output, errors] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ status, errors: status === 0 ? "" : output + errors }).toEqual({
    status: 0,
    errors: "",
  });
}, 15_000);
