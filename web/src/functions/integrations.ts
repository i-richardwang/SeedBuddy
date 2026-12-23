import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  apiKeyRefSchema,
  apiKeyRequestSchema,
  mcpClientRefSchema,
} from "../domain/auth/integrations";
import type { IntegrationsDetail } from "../domain/auth/read-model";
import {
  disconnectMcpClient,
  issueApiKey,
  listApiKeys,
  listMcpClients,
  oauthClientInfo,
  revokeApiKey,
} from "../server/auth/public";
import { deploymentEndpoint } from "../server/infra/deployment";
import { signedIn } from "./access";

export const getIntegrations = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .handler(async ({ context }): Promise<IntegrationsDetail> => {
    const user = context.user.id;
    const [apiKeys, mcpClients] = await Promise.all([
      listApiKeys(user),
      listMcpClients(user),
    ]);
    return {
      apiKeys,
      mcpClients,
      mcpUrl: deploymentEndpoint().mcpResource,
    };
  });

export const createApiKey = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(apiKeyRequestSchema)
  .handler(async ({ data, context }) => issueApiKey(context.user.id, data));

export const removeApiKey = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(apiKeyRefSchema)
  .handler(async ({ data, context }) =>
    revokeApiKey(context.user.id, data.key),
  );

export const removeMcpClient = createServerFn({ method: "POST" })
  .middleware([signedIn])
  .validator(mcpClientRefSchema)
  .handler(async ({ data, context }) =>
    disconnectMcpClient(context.user.id, data.client),
  );

export const getOAuthClient = createServerFn({ method: "GET" })
  .middleware([signedIn])
  .validator(
    z.strictObject({
      clientId: z.string(),
      scopes: z.array(z.string()).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const client = await oauthClientInfo(data.clientId, data.scopes);
    if (!client) throw notFound();
    return client;
  });
