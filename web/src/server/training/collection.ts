import { eq } from "drizzle-orm";

import { listBlobs, removeBlob } from "../infra/blobs/store";
import { operationTime, transaction } from "../infra/db/client";
import { trainingJobs } from "../infra/db/schema";
import { parseArtifactPartKey } from "./keys";
import { runIsHeld } from "./runs-access";

/** Sweeps training artifact parts whose execution attempt is no longer held by its worker. */
export async function collectTrainingArtifactParts(): Promise<string[]> {
  const collected: string[] = [];
  for (const key of await listBlobs("training-artifact-parts/")) {
    const reference = parseArtifactPartKey(key);
    if (!reference) continue;
    await transaction(async (db) => {
      const at = await operationTime(db);
      const [run] = await db
        .select({
          attempt: trainingJobs.attempt,
          held: runIsHeld(at),
        })
        .from(trainingJobs)
        .where(eq(trainingJobs.id, reference.trainingRunId))
        .for("update");
      if (run?.held && run.attempt === reference.trainingAttempt) return;
      await removeBlob(key);
      collected.push(key);
    });
  }
  return collected;
}
