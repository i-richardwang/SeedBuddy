import {
  type AgentFailureCode,
  agentOperations,
  describeAgentOperations,
  executeAgentOperation,
} from "../../agent/public";
import { apiKeyPrincipal } from "../../auth/public";
import { httpFailure } from "./failure";

type HttpFailureCode = AgentFailureCode | "unauthorized";

const statusByFailure: Record<
  HttpFailureCode,
  400 | 401 | 403 | 404 | 409 | 500
> = {
  unauthorized: 401,
  invalid_request: 400,
  not_found: 404,
  conflict: 409,
  internal_error: 500,
  forbidden: 403,
};

export function agentFailureResponse(
  code: HttpFailureCode,
  message: string,
): Response {
  return httpFailure(message, statusByFailure[code]);
}

function agentKeyRefusal(): Response {
  return agentFailureResponse(
    "unauthorized",
    "An active API key with an authorized scope is required",
  );
}

async function handleAgentOperationCall(
  operation: string,
  request: Request,
  user: string,
): Promise<Response> {
  let input: unknown = {};
  const body = await request.text();
  if (body) {
    try {
      input = JSON.parse(body);
    } catch {
      return agentFailureResponse(
        "invalid_request",
        "Request body must be JSON",
      );
    }
  }
  const outcome = await executeAgentOperation(operation, input, user);
  return outcome.ok
    ? Response.json({ result: outcome.output })
    : agentFailureResponse(outcome.code, outcome.message);
}

export async function serveAgentOperationCall(
  operation: string,
  request: Request,
): Promise<Response> {
  const op = agentOperations.get(operation);
  const key = await apiKeyPrincipal(request, ...(op?.scopes ?? []));
  if (!key) return agentKeyRefusal();
  if (!op) return agentFailureResponse("not_found", "Unknown operation");
  return handleAgentOperationCall(operation, request, key.user);
}

export async function serveAgentInterface(request: Request): Promise<Response> {
  const key = await apiKeyPrincipal(request);
  if (!key) return agentKeyRefusal();
  return Response.json({
    call: "POST /api/agent/<name> with the operation's JSON input",
    upload:
      "POST image bytes to /api/images to obtain the digest create-observation and assign-images-to-observation expect",
    operations: describeAgentOperations(key.scopes),
  });
}
