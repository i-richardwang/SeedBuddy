import { sql } from "drizzle-orm";

import { expectedFraming } from "../images/public";
import type { Executor } from "../infra/db/client";
import { inferenceTasks, modelVersions } from "../infra/db/schema";
import { validationBenchmark } from "./benchmark";
import {
  effectiveExperimentVersion,
  hasFreshOutcome,
  taskIsCurrent,
  versionCanInfer,
} from "./reading-sql";

/**
 * Queues every demanded image that has no fresh detection. A finished task restarts when
 * its detection went stale, and a failed or waiting one when its last attempt read an older
 * framing. A failure under the current framing stays failed until someone retries it.
 */
export async function materializeInferenceDemand(
  at: Date,
  db: Executor,
): Promise<void> {
  const now = sql`${at.toISOString()}::timestamptz`;
  const restartable = sql`(${inferenceTasks.status} = 'succeeded'
    or (${inferenceTasks.status} in ('queued', 'failed') and ${inferenceTasks.attemptsInCycle} > 0 and not (${taskIsCurrent()})))`;
  const imageId = sql`d.image_id`;
  const versionId = sql`d.model_version_id`;
  await db.execute(sql`
    with demand as (
      select distinct i.image_id, ${effectiveExperimentVersion} as model_version_id
      from experiment_observation_images i
      join experiments on experiments.id=i.experiment_id
      join models on models.id=experiments.model_id
      where experiments.archived_at is null
        and ${effectiveExperimentVersion} is not null
        and not exists (select 1 from annotation_heads a where a.image_id=i.image_id and a.model_id=experiments.model_id and a.complete)
      union
      select b.image_id, v.id from (${validationBenchmark}) b
      join model_versions v on v.id=b.candidate_id or v.id=b.current_version_id
      union
      select s.image_id, m.current_version_id
      from model_samples s join models m on m.id=s.model_id
      where m.current_version_id is not null
        and not exists (select 1 from annotation_heads a where a.image_id=s.image_id and a.model_id=s.model_id and a.complete)
    )
    insert into inference_tasks (image_id, model_version_id, status, created_at, available_at)
    select d.image_id, d.model_version_id, 'queued', ${now}, ${now}
    from demand d
    join images on images.id=d.image_id
    join ${modelVersions} on ${modelVersions.id}=d.model_version_id and ${versionCanInfer()}
    where ${expectedFraming(imageId, versionId)} is not null
      and not ${hasFreshOutcome(imageId, versionId)}
      and not exists (select 1 from inference_tasks where image_id=d.image_id and model_version_id=d.model_version_id and not ${restartable})
    order by d.model_version_id, d.image_id
    for share of images skip locked
    on conflict (image_id, model_version_id) do update
    set status='queued', attempts_in_cycle=0, available_at=excluded.available_at, finished_at=null, error=null
    where ${restartable}
  `);
  // Restoring an earlier framing makes its detection fresh again, so nothing is left to run.
  await db.execute(sql`
    with settled as (
      select image_id, model_version_id from inference_tasks
      where ${inferenceTasks.status} in ('queued', 'failed') and ${hasFreshOutcome(inferenceTasks.imageId, inferenceTasks.modelVersionId)}
      for update skip locked
    )
    update inference_tasks set status='succeeded', finished_at=${now}, error=null
    from settled
    where inference_tasks.image_id=settled.image_id and inference_tasks.model_version_id=settled.model_version_id
  `);
}
