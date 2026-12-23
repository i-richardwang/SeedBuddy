import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  applyBefore,
  applyFrom,
  applyMigration,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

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
const names = Object.keys(OPS) as OpName[];
const ids = Object.fromEntries(
  names.map((name) => [name, crypto.randomUUID()]),
) as Record<OpName, string>;

let db: MigrationDatabase;

beforeAll(async () => {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);
  await db.rows(
    `insert into models(id,name,classes,counted_classes,area,annotation)
     values($1,'Model','["seed"]','["seed"]','image','{}')`,
    [MODEL],
  );
  for (const index of SCAN_STATUSES.keys())
    await db.rows(
      "insert into images(id,width,height,bytes,received_at) values($1,10,10,1,now())",
      [digest(index)],
    );
  for (const id of [PATCH, SCAN])
    await db.rows(
      "insert into annotation_changesets(id,model_id,title,actor,frozen,created_at) values($1,$2,'Proposal','agent',true,now())",
      [id, MODEL],
    );
  await db.rows(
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
  await db.rows(
    "insert into annotation_changeset_images(changeset_id,image_id) values($1,$2)",
    [PATCH, digest(0)],
  );
  for (const [index, status] of SCAN_STATUSES.entries())
    await db.rows(
      "insert into annotation_changeset_images(changeset_id,image_id,scan_status,confirmed_revision_id) values($1,$2,$3,$4)",
      [SCAN, digest(index), status, status === "confirmed" ? REVISION : null],
    );
  for (const [position, name] of names.entries()) {
    const op: { status: string; conflict: string | null; receipt?: boolean } =
      OPS[name];
    await db.rows(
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
  await applyMigration(db, MIGRATION);
});
afterAll(() => db.close());

test("0026 names each proposed image a scan or a patch and keeps its status", async () => {
  expect(
    await db.rows(
      "select kind, scan_status from annotation_changeset_images order by kind, image_id",
    ),
  ).toEqual([
    { kind: "patch", scan_status: null },
    ...SCAN_STATUSES.map((scan_status) => ({ kind: "scan", scan_status })),
  ]);
});

test("0026 leaves conflicts to pending operations and moves settled ones to the reason", async () => {
  const stored = await db.rows<{ id: string }>(
    "select id, status, conflict, resolution_reason from annotation_changeset_ops order by position",
  );
  expect(stored).toEqual(
    names.map((name) => {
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
    db.rows(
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
    db.rows(`update annotation_changeset_ops set ${change} where id=$1`, [
      ids[name],
    ]),
  ).rejects.toThrow("changeset_op_state_check");
});

test("0026 backfills missing decided_by on historical settled operations from 0021 through 0027", async () => {
  const legacyDb = await openMigrationDatabase();
  try {
    await applyBefore(legacyDb, "0021_unified_annotation");
    const box = {
      id: "b1",
      class: "seed",
      bbox: { x: 1, y: 2, width: 3, height: 4 },
    };
    const doc = (image: string, instances: (typeof box)[]) => ({
      schemaVersion: 1,
      image: { digest: image, width: 10, height: 10 },
      instances,
    });
    await legacyDb.rows(
      `insert into models(id,name,task,classes,counted_classes,area,annotation)
       values('old','Old','object_detection','["seed"]','["seed"]','image','{}')`,
    );
    const appliedImg = digest(1);
    const revertedImg = digest(2);
    const rejectedImg = digest(3);
    for (const img of [appliedImg, revertedImg, rejectedImg])
      await legacyDb.rows(
        "insert into images(id,width,height,bytes,received_at) values($1,10,10,1,now())",
        [img],
      );

    const appliedOp = crypto.randomUUID();
    const revertedOp = crypto.randomUUID();
    const rejectedOp = crypto.randomUUID();
    const batch = crypto.randomUUID();
    const appliedRev = crypto.randomUUID();
    const revertedApplyRev = crypto.randomUUID();
    const revertedUndoRev = crypto.randomUUID();

    await legacyDb.rows(
      `insert into annotation_changesets(id,model_id,title,actor,instructions_hash,frozen,created_at)
       values($1,'old','history','agent','rules',true,now())`,
      [batch],
    );
    for (const img of [appliedImg, revertedImg, rejectedImg])
      await legacyDb.rows(
        "insert into annotation_changeset_images(changeset_id,image_id,full_scan) values($1,$2,true)",
        [batch, img],
      );

    // Pre-0021 rows could omit decided_by while remaining valid through 0024.
    for (const [id, img, status] of [
      [appliedOp, appliedImg, "applied"],
      [revertedOp, revertedImg, "reverted"],
      [rejectedOp, rejectedImg, "rejected"],
    ] as const)
      await legacyDb.rows(
        `insert into annotation_changeset_ops(id,changeset_id,image_id,op,delta,status)
         values($1,$2,$3,$4,$5,$6)`,
        [
          id,
          batch,
          img,
          { type: "add", box },
          { before: [], after: [box] },
          status,
        ],
      );

    await legacyDb.rows(
      `insert into annotation_revisions(id,image_id,model_id,actor,source,changeset_id,op_id,before_complete,complete,ops,delta,created_at)
       values($1,$2,'old','alice','human',$3,$4,false,true,$5,$6,now())`,
      [
        appliedRev,
        appliedImg,
        batch,
        appliedOp,
        [{ type: "add", box }],
        { before: [], after: [box] },
      ],
    );
    await legacyDb.rows(
      `insert into annotations(image_id,model_id,revision_id,complete,document,updated_at)
       values($1,'old',$2,true,$3,now())`,
      [appliedImg, appliedRev, doc(appliedImg, [box])],
    );

    await legacyDb.rows(
      `insert into annotation_revisions(id,image_id,model_id,actor,source,changeset_id,op_id,before_complete,complete,ops,delta,created_at)
       values($1,$2,'old','alice','human',$3,$4,false,true,$5,$6,now())`,
      [
        revertedApplyRev,
        revertedImg,
        batch,
        revertedOp,
        [{ type: "add", box }],
        { before: [], after: [box] },
      ],
    );
    await legacyDb.rows(
      `insert into annotation_revisions(id,image_id,model_id,actor,source,parent_revision_id,changeset_id,op_id,before_complete,complete,ops,delta,created_at)
       values($1,$2,'old','bob','revert',$3,$4,$5,true,false,$6,$7,now())`,
      [
        revertedUndoRev,
        revertedImg,
        revertedApplyRev,
        batch,
        revertedOp,
        [{ type: "remove", boxId: box.id }],
        { before: [box], after: [] },
      ],
    );
    await legacyDb.rows(
      `insert into annotations(image_id,model_id,revision_id,complete,document,updated_at)
       values($1,'old',$2,false,$3,now())`,
      [revertedImg, revertedUndoRev, doc(revertedImg, [])],
    );

    await applyFrom(legacyDb, "0021_unified_annotation");

    expect(
      await legacyDb.rows(
        `select id, status, decided_by, applied_revision_id
         from annotation_changeset_ops
         order by image_id`,
      ),
    ).toEqual([
      {
        id: appliedOp,
        status: "applied",
        decided_by: "alice",
        applied_revision_id: appliedRev,
      },
      {
        id: revertedOp,
        status: "reverted",
        decided_by: "unknown",
        applied_revision_id: revertedApplyRev,
      },
      {
        id: rejectedOp,
        status: "rejected",
        decided_by: "unknown",
        applied_revision_id: null,
      },
    ]);
  } finally {
    await legacyDb.close();
  }
});
