import { desc, eq, sql } from "drizzle-orm";

import type { TrainingRunOverview } from "../../domain/training/read-model";
import { database, type Executor } from "../infra/db/client";
import {
  trainingEpochs,
  trainingJobs,
  trainingRecords,
  trainingSnapshots,
  users,
} from "../infra/db/schema";
import { toTrainingRecord } from "../training/public";

export async function listTrainingRunOverviews(
  of: { modelId: string },
  db?: Executor,
): Promise<TrainingRunOverview[]> {
  db ??= await database();
  const stream = sql`${trainingEpochs.runId} = ${trainingRecords.id} and ${trainingEpochs.attempt} is not distinct from ${trainingJobs.attempt}`;
  const rows = await db
    .select({
      record: trainingRecords,
      job: trainingJobs,
      senderName: users.name,
      snapshotArea: trainingSnapshots.area,
      completed: sql<number>`(select count(*)::integer from ${trainingEpochs} where ${stream})`,
    })
    .from(trainingRecords)
    .leftJoin(trainingJobs, eq(trainingJobs.id, trainingRecords.id))
    .leftJoin(users, eq(users.id, trainingJobs.senderId))
    .leftJoin(
      trainingSnapshots,
      eq(trainingSnapshots.id, trainingRecords.snapshotId),
    )
    .where(eq(trainingRecords.modelId, of.modelId))
    .orderBy(desc(trainingRecords.createdAt), desc(trainingRecords.id));
  return rows.map(({ record, job, senderName, completed, snapshotArea }) => ({
    ...toTrainingRecord(record, job),
    completed,
    senderName,
    senderId: job?.senderId ?? null,
    snapshotArea: record.kind === "managed" ? snapshotArea : null,
  }));
}
