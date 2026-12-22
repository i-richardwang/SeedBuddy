import type { z } from "zod";

import type { ApiScope } from "./auth/integrations";

/**
 * What one write accepts, answers and requires. Server Functions validate with `input`, and the
 * agent catalog projects the whole contract to HTTP and MCP, so both speak the same field names.
 */
export interface CommandContract<
  Input extends z.ZodType = z.ZodType,
  Output extends z.ZodType = z.ZodType,
> {
  /** Public: external HTTP and MCP callers use this name. */
  name: string;
  /** An agent credential needs any one of these. */
  scopes: readonly ApiScope[];
  destructive: boolean;
  /** Repeating the same call changes nothing further. */
  idempotent?: true;
  input: Input;
  output: Output;
}

export function defineCommand<
  Input extends z.ZodType,
  Output extends z.ZodType,
>(contract: CommandContract<Input, Output>): CommandContract<Input, Output> {
  return contract;
}
