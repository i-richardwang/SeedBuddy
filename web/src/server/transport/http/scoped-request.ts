import { requireMcpAuth } from "@better-auth/mcp";

import {
  API_KEY_PREFIX,
  type ApiScope,
} from "../../../domain/auth/integrations";
import {
  apiKeyPrincipal,
  auth,
  bearerToken,
  mcpClientPrincipal,
} from "../../auth/public";
import { deploymentEndpoint } from "../../infra/deployment";
import { apiResponse, httpFailure } from "./failure";
import { readSession } from "./session";

export async function scopedRequest(
  request: Request,
  scopes: readonly ApiScope[],
  handle: (actor: string) => Promise<Response>,
): Promise<Response> {
  return apiResponse(async () => {
    const hasAuthorization = request.headers.has("authorization");
    if (hasAuthorization && !bearerToken(request)?.startsWith(API_KEY_PREFIX)) {
      const verified = requireMcpAuth(
        await auth(),
        async (_, claims) => {
          const principal = await mcpClientPrincipal(claims);
          if (!principal)
            return httpFailure("The authorization is no longer active", 401);
          if (!scopes.some((scope) => principal.scopes.includes(scope)))
            return httpFailure("The token lacks a required permission", 403);
          return handle(principal.user);
        },
        { resource: deploymentEndpoint().mcpResource },
      );
      const response = await verified(request);
      const challenge = response.headers.get("www-authenticate");
      if (response.status === 401 && challenge) {
        return httpFailure("A valid OAuth access token is required", 401, {
          "WWW-Authenticate": challenge,
        });
      }
      return response;
    }
    const actor = hasAuthorization
      ? (await apiKeyPrincipal(request, ...scopes))?.user
      : (await readSession(request.headers))?.id;
    if (!actor)
      return httpFailure("A session or scoped credential is required", 401);
    return handle(actor);
  });
}
