import type { Connection, Executor } from "../infra/db/connection";
import { installBuiltinModels } from "./registry";

/**
 * Runs migrations, registers builtins, then `upgrades`: what migrations leave to the application.
 * Closes the connection if any of them fails.
 */
export async function prepareDatabase(
  connection: Connection,
  upgrades: readonly ((db: Executor) => Promise<void>)[] = [],
): Promise<Connection> {
  try {
    await connection.migrate();
    await installBuiltinModels(connection.db);
    for (const upgrade of upgrades) await upgrade(connection.db);
  } catch (error) {
    await connection.close();
    throw error;
  }
  return connection;
}
