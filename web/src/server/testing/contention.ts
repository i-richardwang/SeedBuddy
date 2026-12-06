import { test } from "bun:test";
import postgres from "postgres";

// Multi-session lock contention requires a live Postgres server (skipped on PGlite).
export const testDatabaseUrl = process.env.SEEDBUDDY_TEST_DATABASE_URL;
export const contendedTest = testDatabaseUrl ? test : test.skip;

export async function waitForLockContention(
  url: string,
  sessions = 1,
): Promise<void> {
  const observer = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [waiting] = await observer<{ sessions: number }[]>`
        select count(*)::int as sessions from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'
      `;
      if ((waiting?.sessions ?? 0) >= sessions) return;
      await Bun.sleep(10);
    }
    throw new Error(`Expected ${sessions} sessions waiting for a lock`);
  } finally {
    await observer.end();
  }
}
