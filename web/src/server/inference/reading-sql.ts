import { type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import {
  experiments,
  inferenceTasks,
  models,
  modelVersions,
} from "../infra/db/schema";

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

export function versionCanInfer(
  version: { artifact: SQLWrapper; retiredAt: SQLWrapper } = modelVersions,
) {
  return sql<boolean>`(${version.artifact} is not null and ${version.retiredAt} is null)`;
}

const candidate = alias(modelVersions, "v");

export function runnableVersion(version: SQLWrapper | string) {
  return sql<
    string | null
  >`(select v.id from model_versions v where v.id = ${version} and ${versionCanInfer(candidate)})`;
}

/** An invalidated target retains its attempt counter until demand schedules it again. */
export const taskIsScheduled = sql<boolean>`isfinite(${inferenceTasks.availableAt})`;
