import { z } from "zod";

import { failureCategory } from "../../domain/errors";
import { transaction } from "../infra/db/client";
import { type AgentOperation, type AgentPanel, Presented } from "./definition";
import { agentOperations, agentTools } from "./operations";

export type AgentFailureCode =
  "forbidden" | "invalid_request" | "not_found" | "conflict" | "internal_error";

export type AgentCallResult =
  | { ok: true; output: unknown }
  | { ok: false; code: AgentFailureCode; message: string };

type AgentToolResult =
  | { ok: true; output: unknown; panels: readonly AgentPanel[] }
  | Extract<AgentCallResult, { ok: false }>;

interface PreparedOperation {
  operation: AgentOperation;
  input: unknown;
}

function failure(
  code: AgentFailureCode,
  message: string,
): Extract<AgentCallResult, { ok: false }> {
  return { ok: false, code, message };
}

function prepareOperation(
  name: string,
  input: unknown,
  registry: ReadonlyMap<string, AgentOperation>,
): PreparedOperation | Extract<AgentCallResult, { ok: false }> {
  const operation = registry.get(name);
  if (!operation) {
    return failure("not_found", "Unknown operation");
  }
  const parsed = operation.input.safeParse(input);
  return parsed.success
    ? { operation, input: parsed.data }
    : failure("invalid_request", z.prettifyError(parsed.error));
}

export async function executeAgentOperation(
  name: string,
  input: unknown,
  user: string,
): Promise<AgentCallResult> {
  const result = await execute(name, input, user, agentOperations);
  return result.ok ? { ok: true, output: result.output } : result;
}

/** Runs any tool of the catalog, with the panels it shows. */
export function executeAgentTool(
  name: string,
  input: unknown,
  user: string,
): Promise<AgentToolResult> {
  return execute(name, input, user, agentTools);
}

async function execute(
  name: string,
  input: unknown,
  user: string,
  registry: ReadonlyMap<string, AgentOperation>,
): Promise<AgentToolResult> {
  const prepared = prepareOperation(name, input, registry);
  if ("ok" in prepared) return prepared;
  const { operation, input: parsed } = prepared;
  try {
    const validate = (answer: unknown) => {
      const { output, panels } =
        answer instanceof Presented ? answer : { output: answer, panels: [] };
      return { output: operation.output.parse(output ?? null), panels };
    };
    const answer =
      operation.kind === "command" && operation.transaction === "operation"
        ? await transaction(async (db) =>
            validate(await operation.handler(parsed, db, user)),
          )
        : validate(await operation.handler(parsed, user));
    return { ok: true, ...answer };
  } catch (error) {
    return classifyAgentFailure(error, operation.name);
  }
}

export function classifyAgentFailure(
  error: unknown,
  operation: string,
): Extract<AgentCallResult, { ok: false }> {
  const category = failureCategory(error);
  if (category !== null)
    return failure(
      category,
      error instanceof Error ? error.message : String(error),
    );
  console.error(`Agent operation ${operation} failed:`, error);
  return failure("internal_error", "Internal error");
}
