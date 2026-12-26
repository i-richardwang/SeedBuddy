import type { Executor } from "../infra/db/client";
import { ADVISORY_LOCK_CLASS, advisoryXactLock } from "../infra/db/locks";

/** Serializes writes per (image, modelVersion) in the inference lock class. */
export async function lockDetection(
  digest: string,
  versionId: string,
  db: Executor,
): Promise<void> {
  await advisoryXactLock(
    ADVISORY_LOCK_CLASS.inference,
    `${digest}:${versionId}`,
    db,
  );
}
