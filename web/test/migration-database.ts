import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";

import journal from "../drizzle/meta/_journal.json";
import type { Executor } from "../src/server/infra/db/client";
import { connect } from "../src/server/infra/db/connection";
import * as schema from "../src/server/infra/db/schema";
import { testDatabaseUrl } from "../src/server/testing/contention";

/** One session of an empty database, where migrations are applied step by step. */
export interface MigrationDatabase {
  exec(statements: string): Promise<unknown>;
  rows<T>(query: string, values?: unknown[]): Promise<T[]>;
  /** The application's own access to it, once the schema is current. */
  application(): Promise<Executor>;
  close(): Promise<void>;
}

/** Real PostgreSQL when the tests have a server, PGlite otherwise. */
export function openMigrationDatabase(): Promise<MigrationDatabase> {
  return testDatabaseUrl
    ? openPostgres(testDatabaseUrl)
    : Promise.resolve(openPGlite());
}

function openPGlite(): MigrationDatabase {
  const db = new PGlite();
  return {
    exec: (statements) => db.exec(statements),
    rows: async <T>(query: string, values: unknown[] = []) =>
      (await db.query<T>(query, values)).rows,
    application: async () => {
      const { drizzle } = await import("drizzle-orm/pglite");
      return drizzle({ client: db, schema });
    },
    close: () => db.close(),
  };
}

async function openPostgres(server: string): Promise<MigrationDatabase> {
  const name = `migration_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = postgres(server, { max: 1, onnotice: () => {} });
  await admin`create database ${admin(name)}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  // A single session, because the migrations define functions in pg_temp.
  const db = postgres(url.href, { max: 1, onnotice: () => {} });
  let application: ReturnType<typeof connect> | undefined;
  return {
    // Await inside an async wrapper so postgres.js's lazy Query executes even under `expect().rejects`.
    exec: async (statements) => {
      await db.unsafe(statements);
    },
    rows: async <T>(query: string, values: unknown[] = []) => [
      ...(await db.unsafe<T[] & postgres.Row[]>(query, values as never[])),
    ],
    application: async () => {
      application ??= connect(url.href);
      return (await application).db;
    },
    close: async () => {
      await (await application)?.close();
      await db.end();
      await admin`drop database ${admin(name)}`;
      await admin.end();
    },
  };
}

async function script(tag: string) {
  return Bun.file(`drizzle/${tag}.sql`).text();
}

/** Statement by statement, so nothing a later one relies on can hide in a shared transaction. */
export async function applyMigration(db: MigrationDatabase, tag: string) {
  for (const statement of (await script(tag)).split("--> statement-breakpoint"))
    if (statement.trim()) await db.exec(statement);
}

export async function applyBefore(db: MigrationDatabase, migration: string) {
  for (const { tag } of journal.entries)
    if (tag < migration) await db.exec(await script(tag));
}

export async function applyFrom(db: MigrationDatabase, migration: string) {
  for (const { tag } of journal.entries)
    if (tag >= migration) await applyMigration(db, tag);
}
