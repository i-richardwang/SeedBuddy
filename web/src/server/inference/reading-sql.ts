import { type SQLWrapper, sql } from "drizzle-orm";

import { experiments, models } from "../infra/db/schema";

export const effectiveExperimentVersion = sql<
  string | null
>`case when ${experiments.pinnedVersionId} is not null then ${experiments.pinnedVersionId}
  when ${experiments.archivedAt} is not null then null else ${models.currentVersionId} end`;

export function currentVersion(modelId: SQLWrapper | string) {
  return sql`(
    select m.current_version_id
    from models m
    where m.id = ${modelId}
  )`;
}

/** Only versions with a live artifact can receive inference work. */
export function runnableVersion(version: SQLWrapper) {
  return sql<
    string | null
  >`(select v.id from model_versions v where v.id = ${version} and v.artifact is not null and v.retired_at is null)`;
}
