import type { Executor } from "../infra/db/client";
import { ADVISORY_LOCK_CLASS, advisoryXactLock } from "../infra/db/locks";

/** Serializes blob creation/deletion per image digest. Lock multiple digests in sorted order. */
export async function lockImage(digest: string, db: Executor): Promise<void> {
  await advisoryXactLock(ADVISORY_LOCK_CLASS.images, digest, db);
}
