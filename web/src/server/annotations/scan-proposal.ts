import { and, asc, eq } from "drizzle-orm";

import { projectScan } from "../../domain/annotation/changesets";
import type {
  AnnotationInstance,
  AnnotationRef,
} from "../../domain/annotation/schema";
import type { Executor } from "../infra/db/client";
import { changesetOps } from "../infra/db/schema";

export function scanRows(
  ref: AnnotationRef,
  changesetId: string,
  db: Executor,
) {
  return db
    .select()
    .from(changesetOps)
    .where(
      and(
        eq(changesetOps.changesetId, changesetId),
        eq(changesetOps.imageId, ref.digest),
      ),
    )
    .orderBy(asc(changesetOps.position));
}

/** Apply outstanding scan operations to the observed head, preserving independent edits. */
export async function scanProposal(
  ref: AnnotationRef,
  changesetId: string,
  instances: AnnotationInstance[],
  db: Executor,
  rows?: (typeof changesetOps.$inferSelect)[],
) {
  const operations = rows ?? (await scanRows(ref, changesetId, db));
  return projectScan(
    instances,
    operations
      .filter((row) => row.status === "pending")
      .map((row) => row.delta),
    "human",
  );
}
