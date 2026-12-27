import { apiKey } from "@better-auth/api-key";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin, jwt } from "better-auth/plugins";
import { createAccessControl } from "better-auth/plugins/access";
import { adminAc, defaultStatements } from "better-auth/plugins/admin/access";
import { count } from "drizzle-orm";

import {
  API_KEY_PREFIX,
  API_SCOPES,
  MAX_API_KEY_DAYS,
} from "../../domain/auth/integrations";
import { MIN_PASSWORD_LENGTH } from "../../domain/auth/schema";
import * as schema from "../infra/db/auth-schema";
import { database, type Executor } from "../infra/db/client";
import { deploymentEndpoint } from "../infra/deployment";

const accessControl = createAccessControl(defaultStatements);
const ROLES = {
  admin: accessControl.newRole({
    ...adminAc.statements,
    user: adminAc.statements.user.filter(
      (action): action is Exclude<typeof action, "impersonate"> =>
        action !== "impersonate",
    ),
  }),
  member: accessControl.newRole({}),
};

function build(db: Executor) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is required");
  }
  const deployment = deploymentEndpoint();
  return betterAuth({
    appName: "SeedBuddy",
    baseURL: deployment.origin,
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, usePlural: true }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
    },
    plugins: [
      admin({
        ac: accessControl,
        roles: ROLES,
        defaultRole: "member",
        adminRoles: ["admin"],
      }),
      apiKey({
        defaultPrefix: API_KEY_PREFIX,
        requireName: true,
        rateLimit: { enabled: false },
        keyExpiration: {
          defaultExpiresIn: null,
          minExpiresIn: 1,
          maxExpiresIn: MAX_API_KEY_DAYS,
        },
        schema: { apikey: { modelName: "apiKey" } },
      }),
      jwt({ schema: { jwks: { modelName: "jwk" } } }),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: deployment.mcpResource,
        scopes: ["openid", "profile", "email", "offline_access", ...API_SCOPES],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
      }),
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });
}

type Auth = ReturnType<typeof build>;

async function installFirstAdmin(instance: Auth, db: Executor): Promise<void> {
  const [{ total }] = await db.select({ total: count() }).from(schema.users);
  if (total !== 0) return;
  const email = process.env.SEEDBUDDY_ADMIN_EMAIL;
  const password = process.env.SEEDBUDDY_ADMIN_PASSWORD;
  if (!email || !password) {
    console.warn(
      "No accounts exist and SEEDBUDDY_ADMIN_EMAIL / SEEDBUDDY_ADMIN_PASSWORD are unset: nobody can sign in",
    );
    return;
  }
  await instance.api.createUser({
    body: { email, password, name: "Administrator", role: "admin" },
  });
}

let ready: Promise<Auth> | undefined;

async function open(): Promise<Auth> {
  const db = await database();
  const instance = build(db);
  await installFirstAdmin(instance, db);
  return instance;
}

export function auth(): Promise<Auth> {
  ready ??= open().catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return ready;
}
