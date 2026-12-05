import type { JWTPayload } from "better-auth";
import { and, eq } from "drizzle-orm";

import { API_SCOPES, type Principal } from "../../domain/auth/integrations";
import { database, operationTime } from "../infra/db/client";
import { oauthClients, oauthConsents, users } from "../infra/db/schema";
import { consentGrantScopes } from "./mcp-clients";

function stringClaim(claims: JWTPayload, name: string): string | null {
  const value = claims[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function mcpClientId(claims: JWTPayload): string | null {
  return stringClaim(claims, "client_id") ?? stringClaim(claims, "azp");
}

/** Verifies that the JWT's user, OAuth client, and consent are all still active. */
export async function mcpClientPrincipal(
  claims: JWTPayload,
): Promise<Principal | null> {
  const userId = stringClaim(claims, "sub");
  const clientId = mcpClientId(claims);
  if (!userId || !clientId) return null;

  const db = await database();
  const authorizations = await db
    .select({
      banned: users.banned,
      scopes: consentGrantScopes(await operationTime(db)),
      clientDisabled: oauthClients.disabled,
    })
    .from(oauthConsents)
    .innerJoin(users, eq(users.id, oauthConsents.userId))
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthConsents.clientId))
    .where(
      and(
        eq(oauthConsents.userId, userId),
        eq(oauthConsents.clientId, clientId),
      ),
    );
  if (
    !authorizations.length ||
    authorizations.some((row) => row.banned || row.clientDisabled)
  )
    return null;
  const granted = new Set(authorizations.flatMap((row) => row.scopes));
  const claimed = stringClaim(claims, "scope")?.split(/\s+/) ?? [];
  const scopes = API_SCOPES.filter(
    (scope) => claimed.includes(scope) && granted.has(scope),
  );
  return scopes.length ? { user: userId, client: clientId, scopes } : null;
}
