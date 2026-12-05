import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";

import { McpClientNotFoundError } from "../../domain/auth/errors";
import {
  API_SCOPES,
  type McpClient,
  mcpClientSchema,
} from "../../domain/auth/integrations";
import { database, operationTime, transaction } from "../infra/db/client";
import {
  oauthClients,
  oauthConsents,
  oauthRefreshTokens,
} from "../infra/db/schema";

/** Combines latest consent scopes with active refresh-token grants, since consent only stores the most recent approval. */
export function consentGrantScopes(at: Date) {
  return sql<string[]>`${oauthConsents.scopes} || array(
    select distinct unnest(${oauthRefreshTokens.scopes})
    from ${oauthRefreshTokens} where ${and(
      eq(oauthRefreshTokens.clientId, oauthConsents.clientId),
      eq(oauthRefreshTokens.userId, oauthConsents.userId),
      isNull(oauthRefreshTokens.revoked),
      gt(oauthRefreshTokens.expiresAt, at),
    )})`.mapWith(oauthConsents.scopes);
}

export async function listMcpClients(user: string): Promise<McpClient[]> {
  const db = await database();
  const rows = await db
    .select({
      id: oauthConsents.id,
      clientId: oauthConsents.clientId,
      name: oauthClients.name,
      scopes: consentGrantScopes(await operationTime(db)),
      createdAt: oauthConsents.createdAt,
      updatedAt: oauthConsents.updatedAt,
    })
    .from(oauthConsents)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthConsents.clientId))
    .where(eq(oauthConsents.userId, user))
    .orderBy(desc(oauthConsents.updatedAt));
  return rows.map((row) =>
    mcpClientSchema.parse({
      id: row.id,
      clientId: row.clientId,
      name: row.name ?? row.clientId,
      scopes: API_SCOPES.filter((scope) => row.scopes.includes(scope)),
      grantedAt: row.createdAt.toISOString(),
      lastGrantedAt: row.updatedAt.toISOString(),
    }),
  );
}

export async function disconnectMcpClient(
  user: string,
  id: string,
): Promise<void> {
  await transaction(async (db) => {
    const [consent] = await db
      .delete(oauthConsents)
      .where(and(eq(oauthConsents.id, id), eq(oauthConsents.userId, user)))
      .returning({ clientId: oauthConsents.clientId });
    if (!consent) {
      throw new McpClientNotFoundError(`Unknown MCP client: ${id}`);
    }
    // Disconnect all grants even if the provider recorded multiple consents for this client.
    await db
      .delete(oauthConsents)
      .where(
        and(
          eq(oauthConsents.userId, user),
          eq(oauthConsents.clientId, consent.clientId),
        ),
      );
    const now = await operationTime(db);
    await db
      .update(oauthRefreshTokens)
      .set({ revoked: now })
      .where(
        and(
          eq(oauthRefreshTokens.userId, user),
          eq(oauthRefreshTokens.clientId, consent.clientId),
          isNull(oauthRefreshTokens.revoked),
        ),
      );
  });
}

/** Authorization resolves and stores dynamic and CIMD clients before redirecting to consent. */
export async function oauthClientInfo(
  clientId: string,
  requestedScopes?: string[],
) {
  const [client] = await (
    await database()
  )
    .select({
      name: oauthClients.name,
      uri: oauthClients.uri,
      scopes: oauthClients.scopes,
    })
    .from(oauthClients)
    .where(
      and(
        eq(oauthClients.clientId, clientId),
        eq(oauthClients.disabled, false),
      ),
    );
  if (!client) return null;
  const requested = requestedScopes ?? client.scopes ?? API_SCOPES;
  return {
    name: client.name ?? clientId,
    uri: client.uri,
    scopes: API_SCOPES.filter((scope) => requested.includes(scope)),
  };
}
