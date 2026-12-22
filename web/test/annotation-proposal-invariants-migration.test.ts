import { afterAll, beforeAll, expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";

import journal from "../drizzle/meta/_journal.json";

const MIGRATION = "0026_annotation_proposal_invariants";
const MODEL = "m";
const PATCH = crypto.randomUUID();
const SCAN = crypto.randomUUID();
const REVISION = crypto.randomUUID();
const digest = (n: number) => String(n).repeat(64);
const DELTA = { before: [], after: [] };

const SCAN_STATUSES = [
  "pending",
  "confirmed",
  "rejected",
  "superseded",
  "reverted",
];

/** Every way an operation could be stored before 0026. */
const OPS = {
  waiting: { status: "pending", conflict: null },
  blocked: { status: "pending", conflict: "site-occupied" },
  applied: { status: "applied", conflict: null, receipt: true },
  kept: { status: "applied", conflict: "later-edit", receipt: true },
  rejected: { status: "rejected", conflict: null },
  superseded: { status: "rejected", conflict: "superseded" },
  legacy: { status: "rejected", conflict: "source-changed" },
  reverted: { status: "reverted", conflict: null, receipt: true },
};
type OpName = keyof typeof OPS;
const ids = Object.fromEntries(
  Object.keys(OPS).map((name) => [name, crypto.randomUUID()]),
) as Record<OpName, string>;

let db: PGlite;

async function rows<T>(query: string, values: unknown[] = []) {
  return (await db.query<T>(query, values)).rows;
}

beforeAll(async () => {
  db = new PGlite();
  for (const { tag } of journal.entries)
    if (tag < MIGRATION)
      await db.exec(await Bun.file(`drizzle/${tag}.sql`).text());
  await db.query(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,'Model','["seed"]','["seed"]','image','{}')`,
    [MODEL],
  );
  for (const index of SCAN_STATUSES.keys())
    await db.query(
      "insert into images(id,width,height,bytes,received_at) values($1,10,10,1,now())",
      [digest(index)],
    );
  for (const id of [PATCH, SCAN])
    await db.query(
      "insert into annotation_changesets(id,model_id,title,actor,frozen,created_at) values($1,$2,'Proposal','agent',true,now())",
      [id, MODEL],
    );
  await db.query(
    `insert into annotation_revisions(id,image_id,model_id,actor,source,before_complete,complete,ops,delta,document,created_at)
     values($1,$2,$3,'reviewer','human',false,true,'[]',$4,$5,now())`,
    [
      REVISION,
      digest(1),
      MODEL,
      DELTA,
      {
        schemaVersion: 1,
        image: { digest: digest(1), width: 10, height: 10 },
        instances: [],
      },
    ],
  );
  await db.query(
    "insert into annotation_changeset_images(changeset_id,image_id) values($1,$2)",
    [PATCH, digest(0)],
  );
  for (const [index, status] of SCAN_STATUSES.entries())
    await db.query(
      "insert into annotation_changeset_images(changeset_id,image_id,scan_status,confirmed_revision_id) values($1,$2,$3,$4)",
      [SCAN, digest(index), status, status === "confirmed" ? REVISION : null],
    );
  for (const [position, name] of (Object.keys(OPS) as OpName[]).entries()) {
    const op: { status: string; conflict: string | null; receipt?: boolean } =
      OPS[name];
    await db.query(
      `insert into annotation_changeset_ops(id,position,changeset_id,image_id,op,delta,status,conflict,decided_by,applied_revision_id,applied_delta)
       values($1,$2,$3,$4,'{"type":"flag","point":{"x":1,"y":1}}',$5,$6,$7,$8,$9,$10)`,
      [
        ids[name],
        position,
        PATCH,
        digest(0),
        DELTA,
        op.status,
        op.conflict,
        op.status === "pending" ? null : "reviewer",
        op.receipt ? REVISION : null,
        op.receipt ? DELTA : null,
      ],
    );
  }
  for (const statement of (
    await Bun.file(`drizzle/${MIGRATION}.sql`).text()
  ).split("--> statement-breakpoint"))
    if (statement.trim()) await db.exec(statement);
});
afterAll(() => db.close());

test("0026 names each proposed image a scan or a patch and keeps its status", async () => {
  expect(
    await rows(
      "select kind, scan_status from annotation_changeset_images order by kind, image_id",
    ),
  ).toEqual([
    { kind: "patch", scan_status: null },
    ...SCAN_STATUSES.map((scan_status) => ({ kind: "scan", scan_status })),
  ]);
});

test("0026 leaves conflicts to pending operations and moves settled ones to the reason", async () => {
  const stored = await rows<{ id: string }>(
    "select id, status, conflict, resolution_reason from annotation_changeset_ops order by position",
  );
  expect(stored).toEqual(
    (Object.keys(OPS) as OpName[]).map((name) => {
      const { status, conflict } = OPS[name];
      const settled = status !== "pending";
      return {
        id: ids[name],
        status,
        conflict: settled ? null : conflict,
        resolution_reason: settled ? conflict : null,
      };
    }),
  );
});

test.each([
  ["a patch with a scan status", PATCH, "scan_status='pending'"],
  ["a patch with a receipt", PATCH, `confirmed_revision_id='${REVISION}'`],
  ["a scan without a status", SCAN, "scan_status=null"],
  ["a scan with an unknown status", SCAN, "scan_status='other'"],
  ["a missing kind", SCAN, "kind=null"],
  ["an unknown kind", SCAN, "kind='other'"],
  [
    "a pending scan with a receipt",
    SCAN,
    `scan_status='pending', confirmed_revision_id='${REVISION}'`,
  ],
])("0026 refuses %s", async (_, changeset, change) => {
  await expect(
    db.query(
      `update annotation_changeset_images set ${change} where changeset_id=$1`,
      [changeset],
    ),
  ).rejects.toThrow();
});

test.each<[string, OpName, string]>([
  ["a pending operation with a reason", "waiting", "resolution_reason='x'"],
  ["a pending operation someone decided", "waiting", "decided_by='reviewer'"],
  ["a settled operation with a conflict", "applied", "conflict='x'"],
  [
    "an applied operation without a revision",
    "applied",
    "applied_revision_id=null",
  ],
  ["an applied operation without its delta", "applied", "applied_delta=null"],
  ["a rejected operation nobody decided", "rejected", "decided_by=null"],
  [
    "a rejected operation with a delta",
    "rejected",
    `applied_delta='{"before":[],"after":[]}'`,
  ],
  [
    "a reverted operation without a revision",
    "reverted",
    "applied_revision_id=null",
  ],
  ["an unknown status", "waiting", "status='other'"],
])("0026 refuses %s", async (_, name, change) => {
  await expect(
    db.query(`update annotation_changeset_ops set ${change} where id=$1`, [
      ids[name],
    ]),
  ).rejects.toThrow("changeset_op_state_check");
});
