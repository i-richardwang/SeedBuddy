import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import * as schema from "./schema";

export type Executor = PgDatabase<PgQueryResultHKT, typeof schema>;

const PGLITE_URL = "pglite://";
const MIGRATIONS_FOLDER = `${process.cwd()}/drizzle`;
const POOL_SIZE = 10;
/** Session-level advisory lock key ("seed" / "migr") serializing PostgreSQL migrations across processes. */
const MIGRATION_LOCK_CLASS = 0x73656564;
const MIGRATION_LOCK_OBJECT = 0x6d696772;

export interface Connection {
  db: Executor;
  migrate: () => Promise<void>;
  close: () => Promise<void>;
}

async function migratePostgresLocked(url: string): Promise<void> {
  // Keep the advisory lock, Drizzle's journal check, and the migration transaction on one session.
  const migrator = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrator`select pg_advisory_lock(${MIGRATION_LOCK_CLASS}::int4, ${MIGRATION_LOCK_OBJECT}::int4)`;
    await migratePostgres(drizzlePostgres(migrator, { schema }), {
      migrationsFolder: MIGRATIONS_FOLDER,
    });
  } finally {
    try {
      await migrator`select pg_advisory_unlock(${MIGRATION_LOCK_CLASS}::int4, ${MIGRATION_LOCK_OBJECT}::int4)`;
    } catch {
      // Closing the session below releases any advisory lock if the connection dropped.
    }
    await migrator.end();
  }
}

export async function connect(url: string): Promise<Connection> {
  if (url.startsWith(PGLITE_URL)) {
    // Lazy-loaded dev dependency; omitted from production images.
    const [{ drizzle }, { migrate }] = await Promise.all([
      import("drizzle-orm/pglite"),
      import("drizzle-orm/pglite/migrator"),
    ]);
    const dataDir = url.slice(PGLITE_URL.length);
    const db = dataDir
      ? drizzle({ connection: { dataDir }, schema })
      : drizzle({ schema });
    return {
      db,
      migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_FOLDER }),
      close: () => db.$client.close(),
    };
  }
  const client = postgres(url, { max: POOL_SIZE, onnotice: () => {} });
  const db = drizzlePostgres(client, { schema });
  return {
    db,
    migrate: () => migratePostgresLocked(url),
    close: () => client.end(),
  };
}
