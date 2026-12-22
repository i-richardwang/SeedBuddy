import { z } from "zod";

import { annotationOperations } from "./annotation";
import { corpusOperations } from "./corpus";
import type { AgentOperation } from "./definition";
import { experimentOperations } from "./experiments";
import { inferenceOperations } from "./inference";
import { modelOperations } from "./models";
import { trainingOperations } from "./training";

// Operation names are part of the public HTTP and MCP contract.
const operations: readonly AgentOperation[] = [
  ...experimentOperations,
  ...corpusOperations,
  ...modelOperations,
  ...trainingOperations,
  ...inferenceOperations,
];

function catalog(
  entries: readonly AgentOperation[],
): ReadonlyMap<string, AgentOperation> {
  return new Map(entries.map((operation) => [operation.name, operation]));
}

/** What HTTP callers and the CLI see. Annotation works by looking at images, so it is MCP only. */
export const agentOperations = catalog(operations);

/** Everything, in the order MCP lists it. */
export const agentTools = catalog([...annotationOperations, ...operations]);

export function describeAgentOperations(scopes?: readonly string[]): {
  name: string;
  description: string;
  kind: AgentOperation["kind"];
  scopes: readonly string[];
  destructive: boolean;
  input: unknown;
  output: unknown;
}[] {
  return [...agentOperations.values()]
    .filter(
      (operation) =>
        !scopes || operation.scopes.some((scope) => scopes.includes(scope)),
    )
    .map(({ scopes, name, description, kind, destructive, input, output }) => ({
      scopes,
      name,
      description,
      kind,
      destructive,
      input: z.toJSONSchema(input, { io: "input" }),
      output: z.toJSONSchema(output, { io: "output" }),
    }));
}
