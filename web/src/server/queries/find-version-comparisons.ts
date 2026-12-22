import { sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Tally } from "../../domain/models/classes";
import { compareVersions } from "../../domain/models/comparison";
import type {
  ComparedImage,
  ComparedReading,
  VersionComparisonImages,
} from "../../domain/models/read-model";
import {
  atFreshOutcome,
  taskHasFailed,
  validationBenchmark,
} from "../inference/public";
import type { Executor } from "../infra/db/client";
import { inferenceOutcomes, inferenceTasks } from "../infra/db/schema";

function reading(failed: boolean, counted: Tally | null): ComparedReading {
  return failed ? "failed" : counted;
}

function heldOutImages(
  db: Executor,
  modelId: string,
  versionId: string | undefined,
) {
  const candidateTask = alias(inferenceTasks, "ct");
  const currentTask = alias(inferenceTasks, "rt");
  const candidateOutcome = alias(inferenceOutcomes, "co");
  const currentOutcome = alias(inferenceOutcomes, "ro");
  return db.select({
    versionId: sql<string>`b.candidate_id`,
    currentVersionId: sql<string | null>`b.current_version_id`,
    classes: sql<string[]>`b.classes`,
    digest: sql<string>`b.image_id`,
    filename: sql<string>`b.filename`,
    reviewed: sql<Tally>`b.tally`,
    candidateFailed: taskHasFailed(candidateTask),
    candidateTally: sql<Tally | null>`co.tally`,
    currentFailed: taskHasFailed(currentTask),
    currentTally: sql<Tally | null>`ro.tally`,
  }).from(sql`(${validationBenchmark}) b
    left join inference_tasks ct on ct.image_id=b.image_id and ct.model_version_id=b.candidate_id
    left join inference_tasks rt on rt.image_id=b.image_id and rt.model_version_id=b.current_version_id
    left join inference_outcomes co on ${atFreshOutcome(candidateOutcome, sql`b.image_id`, sql`b.candidate_id`)}
    left join inference_outcomes ro on ${atFreshOutcome(currentOutcome, sql`b.image_id`, sql`b.current_version_id`)}
    where b.model_id=${modelId} ${versionId === undefined ? sql`` : sql`and b.candidate_id=${versionId}`}
    order by b.candidate_id,b.image_id`);
}

export async function findVersionComparisons(
  modelId: string,
  version: string | undefined,
  db: Executor,
): Promise<Map<string, VersionComparisonImages>> {
  const byVersion = new Map<
    string,
    { classes: string[]; current: string | null; images: ComparedImage[] }
  >();
  for (const row of await heldOutImages(db, modelId, version)) {
    const entry = byVersion.get(row.versionId) ?? {
      classes: row.classes,
      current: row.currentVersionId,
      images: [],
    };
    entry.images.push({
      digest: row.digest,
      filename: row.filename,
      reviewed: row.reviewed,
      candidate: reading(row.candidateFailed, row.candidateTally),
      current: reading(row.currentFailed, row.currentTally),
    });
    byVersion.set(row.versionId, entry);
  }
  return new Map(
    [...byVersion].map(([versionId, entry]) => [
      versionId,
      compareVersions(entry.classes, entry.current, entry.images),
    ]),
  );
}
