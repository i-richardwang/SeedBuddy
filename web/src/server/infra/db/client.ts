import { is, type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { PgTransaction } from "drizzle-orm/pg-core";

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
  return ensureTrackedRoot((await handle.ready).db);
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
const trackedRoots = new WeakSet<Executor>();

function runAfterCommit(run: () => void): void {
  try {
    run();
  } catch (error) {
    console.error("afterCommit callback failed", error);
  }
}

function attachSavepointTracking(
  tx: Executor,
  callbacks: (() => void)[],
): void {
  commitCallbacks.set(tx, callbacks);
  if (typeof tx.transaction !== "function") return;
  const baseTransaction = tx.transaction.bind(tx);
  tx.transaction = (async (nestedWork, config) => {
    const nestedCallbacks: (() => void)[] = [];
    const result = await baseTransaction(async (nestedTx) => {
      attachSavepointTracking(nestedTx, nestedCallbacks);
      try {
        return await nestedWork(nestedTx);
      } finally {
        commitCallbacks.delete(nestedTx);
      }
    }, config);
    callbacks.push(...nestedCallbacks);
    return result;
  }) as Executor["transaction"];
}

type TransactionExecutor = Parameters<
  Parameters<Executor["transaction"]>[0]
>[0];

async function runTrackedTransaction<T>(
  baseTransaction: Executor["transaction"],
  work: (db: TransactionExecutor) => Promise<T>,
  config?: Parameters<Executor["transaction"]>[1],
): Promise<T> {
  const callbacks: (() => void)[] = [];
  const result = await baseTransaction(async (tx) => {
    attachSavepointTracking(tx, callbacks);
    try {
      return await work(tx);
    } finally {
      commitCallbacks.delete(tx);
    }
  }, config);
  for (const run of callbacks) runAfterCommit(run);
  return result;
}

function ensureTrackedRoot(db: Executor): Executor {
  if (
    !trackedRoots.has(db) &&
    !is(db, PgTransaction) &&
    typeof db.transaction === "function"
  ) {
    trackedRoots.add(db);
    const baseTransaction = db.transaction.bind(db);
    db.transaction = ((work, config) =>
      runTrackedTransaction(
        baseTransaction,
        work,
        config,
      )) as Executor["transaction"];
  }
  return db;
}

export async function transaction<T>(
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  const db = await database();
  return db.transaction(work);
}

/** Runs once the transaction behind `db` commits, never if it rolls back; at once outside a transaction. */
export function afterCommit(db: Executor, run: () => void): void {
  const callbacks = commitCallbacks.get(db);
  if (callbacks) {
    callbacks.push(run);
    return;
  }
  // Never fire immediately inside an untracked transaction, which may still roll back.
  if (is(db, PgTransaction)) return;
  runAfterCommit(run);
}

export function inTransaction<T>(
  db: Executor | undefined,
  work: (db: Executor) => Promise<T>,
): Promise<T> {
  if (!db) return transaction(work);
  return is(db, PgTransaction)
    ? work(db)
    : ensureTrackedRoot(db).transaction(work);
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
