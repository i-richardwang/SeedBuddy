import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

import type { Connection, Executor } from "./connection";

export type { Executor } from "./connection";

// Stored on globalThis so the pool survives module hot-reloads; failed opens clear `ready` for retry.
interface DatabaseHandle {
  ready?: Promise<Connection>;
  initialize?: () => Promise<Connection>;
}

const HANDLE: unique symbol = Symbol.for("seedbuddy.database");
const runtime = globalThis as typeof globalThis & {
  [HANDLE]?: DatabaseHandle;
};
runtime[HANDLE] ??= {};
const handle: DatabaseHandle = runtime[HANDLE];

export function configureDatabase(initialize: () => Promise<Connection>): void {
  handle.initialize = initialize;
}

export async function database(): Promise<Executor> {
  if (!handle.initialize) {
    throw new Error(
      "Database is not configured; call bootstrap() at the process entry point",
    );
  }
  handle.ready ??= handle.initialize().catch((error: unknown) => {
    handle.ready = undefined;
    throw error;
  });
  return (await handle.ready).db;
}

export async function closeDatabase(): Promise<void> {
  const ready = handle.ready;
  if (!ready) return;
  try {
    await (await ready).close();
  } finally {
    if (handle.ready === ready) handle.ready = undefined;
  }
}

const commitCallbacks = new WeakMap<Executor, (() => void)[]>();

export async function transaction<T>(
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  const db = await database();
  const callbacks: (() => void)[] = [];
  const result = await db.transaction((db) => {
    commitCallbacks.set(db, callbacks);
    return work(db);
  });
  for (const run of callbacks) run();
  return result;
}

/** Runs once the transaction behind `db` commits, never if it rolls back; at once outside a transaction. */
export function afterCommit(db: Executor, run: () => void): void {
  const callbacks = commitCallbacks.get(db);
  if (callbacks) callbacks.push(run);
  else run();
}

export function inTransaction<T>(
  db: Executor | undefined,
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  return db ? work(db) : transaction(work);
}

export async function snapshot<T>(
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  const db = await database();
  return db.transaction((db) => work(db), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}

export function inSnapshot<T>(
  db: Executor | undefined,
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  return db ? work(db) : snapshot(work);
}

/** Sample DB clock once per operation after acquiring its ownership lock; reuse for predicates, fences, and lease expiry. */
export async function operationTime(
  db: Executor,
  suppliedAt?: Date,
): Promise<Date> {
  if (suppliedAt) return suppliedAt;
  const [row] = await db
    .select({ at: sql<string>`clock_timestamp()::text` })
    .from(sql`(select 1) as clock`);
  if (!row) throw new Error("Database clock returned no instant");
  return new Date(row.at);
}

export function single<T>(rows: readonly T[], table: string): T {
  const [row] = rows;
  if (!row) throw new Error(`Expected a row from ${table}`);
  return row;
}

/** Bounds the number of parameters per statement for bulk inserts and IN lists. */
export function* queryBatches<T>(rows: readonly T[]) {
  const size = 500;
  for (let offset = 0; offset < rows.length; offset += size)
    yield rows.slice(offset, offset + size);
}

/** Whether a column is one of a list, which goes as one parameter however long it is. */
export function among(column: SQLWrapper, values: readonly string[]): SQL {
  return sql`${column} = any(${sql.param(values)})`;
}

/** Reads or writes by a list of any length, a batch at a time, and answers with every row. */
export async function mapBatches<T, R>(
  values: readonly T[],
  run: (batch: T[]) => PromiseLike<R[]>,
): Promise<R[]> {
  const rows: R[] = [];
  for (const batch of queryBatches(values))
    for (const row of await run(batch)) rows.push(row);
  return rows;
}
