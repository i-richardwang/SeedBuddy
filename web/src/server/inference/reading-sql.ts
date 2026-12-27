import { type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { expectedFraming, outcomeIsFresh } from "../images/public";
import {
  experiments,
  inferenceAttempts,
  inferenceOutcomes,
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

type Outcome = Parameters<typeof outcomeIsFresh>[0];

/** Matches the fresh detection a version has for an image, if any. */
export function atFreshOutcome(
  outcome: Outcome,
  imageId: SQLWrapper,
  versionId: SQLWrapper,
) {
  return sql<boolean>`(${outcome.imageId} = ${imageId} and ${outcome.modelVersionId} = ${versionId} and ${outcomeIsFresh(outcome)})`;
}

export function hasFreshOutcome(imageId: SQLWrapper, versionId: SQLWrapper) {
  const outcome = alias(inferenceOutcomes, "fresh_outcome");
  return sql<boolean>`exists (select 1 from ${inferenceOutcomes} as ${outcome} where ${atFreshOutcome(outcome, imageId, versionId)})`;
}

interface TaskColumns {
  imageId: SQLWrapper;
  modelVersionId: SQLWrapper;
  attempt: SQLWrapper;
  status: SQLWrapper;
}

/**
 * Whether the latest attempt read the current framing. When it did not, the task's status
 * describes a framing nobody asks for any more, and demand restarts it.
 */
export function taskIsCurrent(task: TaskColumns = inferenceTasks) {
  const last = alias(inferenceAttempts, "last_attempt");
  return sql<boolean>`not exists (select 1 from ${inferenceAttempts} as ${last}
    where ${last.imageId} = ${task.imageId} and ${last.modelVersionId} = ${task.modelVersionId} and ${last.attempt} = ${task.attempt}
      and ${last.framingDigest} is distinct from ${expectedFraming(task.imageId, task.modelVersionId)})`;
}

export function taskHasFailed(task: TaskColumns = inferenceTasks) {
  // Nested so a single-table select keeps the task's alias on its status.
  const failed = sql`${task.status} is not distinct from 'failed' and ${taskIsCurrent(task)}`;
  return sql<boolean>`(${failed})`;
}

/** Whether a fresh detection is shown: present and not superseded by a failed current-framing attempt. */
export function detectionIsShown(
  detected: SQLWrapper,
  task: TaskColumns = inferenceTasks,
) {
  return sql<boolean>`(${detected} and not (${versionCanInfer()} and ${taskHasFailed(task)}))`;
}

/**
 * A task's status as it bears on the current framing: a run still to come, a fresh
 * detection or a failure. Null when the framing moved on since the task finished.
 */
export function currentTaskStatus() {
  const task = inferenceTasks;
  return sql<typeof inferenceTasks.$inferSelect.status | null>`case
    when ${task.status} in ('queued', 'running') then ${task.status}
    when ${taskHasFailed(task)} then 'failed'
    when ${task.status} = 'succeeded' and ${hasFreshOutcome(task.imageId, task.modelVersionId)} then 'succeeded' end`;
}
