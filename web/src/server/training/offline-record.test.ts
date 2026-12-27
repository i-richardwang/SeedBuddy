import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { transaction } from "../infra/db/client";
import { ADVISORY_LOCK_CLASS } from "../infra/db/locks";
import { createModel } from "../models/public";
import { recipe } from "../testing/training";
import { lockOfflineRecord } from "./offline-record";

test("lockOfflineRecord acquires image advisory locks before writing training_record_train_images", async () => {
  const { id: model } = await createModel({
    id: `offline-lock-${crypto.randomUUID()}`,
    name: "Offline lock test",
    classes: ["seed"],
  });
  const first = "1".repeat(64);
  const second = "2".repeat(64);

  const locked = await transaction(async (tx) => {
    await lockOfflineRecord(
      model,
      `run-${crypto.randomUUID()}`,
      {
        recipe,
        corpus: {
          description: "Offline run",
          fingerprint: null,
          snapshotId: null,
          trainDigests: [second, first, second],
        },
      },
      new Date(),
      tx,
    );
    const actual = await tx
      .select({ objid: sql<number>`objid::int4` })
      .from(sql`pg_locks`)
      .where(
        sql`locktype = 'advisory' and classid = ${ADVISORY_LOCK_CLASS.images}::int4 and objsubid = 2 and granted`,
      )
      .orderBy(sql`objid::int4`);
    const expected = await tx
      .select({ objid: sql<number>`hashtext(d)::int4` })
      .from(sql`unnest(array[${first}, ${second}]::text[]) as d`)
      .orderBy(sql`hashtext(d)::int4`);
    return { actual, expected };
  });

  expect(locked.actual).toEqual(locked.expected);
});
