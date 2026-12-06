import { sql } from "drizzle-orm";

import { dishFramingReadySql } from "../images/public";
import type { Executor } from "../infra/db/client";
import { modelVersions } from "../infra/db/schema";
import { validationBenchmark } from "./benchmark";
import {
  effectiveExperimentVersion,
  taskIsScheduled,
  versionCanInfer,
} from "./reading-sql";

export async function materializeInferenceDemand(
  at: Date,
  db: Executor,
): Promise<void> {
  await db.execute(sql`
    with demand as (
      select distinct i.image_id, ${effectiveExperimentVersion} as model_version_id
      from experiment_observation_images i
      join experiments on experiments.id=i.experiment_id
      join models on models.id=experiments.model_id
      where experiments.archived_at is null
        and ${effectiveExperimentVersion} is not null
        and not exists (select 1 from annotations a where a.image_id=i.image_id and a.model_id=experiments.model_id and a.complete)
      union
      select b.image_id, v.id from (${validationBenchmark}) b
      join model_versions v on v.id=b.candidate_id or v.id=b.current_version_id
      union
      select s.image_id, m.current_version_id
      from model_samples s join models m on m.id=s.model_id
      where m.current_version_id is not null
        and not exists (select 1 from annotations a where a.image_id=s.image_id and a.model_id=s.model_id and a.complete)
    )
    insert into inference_tasks (image_id, model_version_id, status, created_at, available_at)
    select d.image_id, d.model_version_id, 'queued', ${at.toISOString()}::timestamptz, ${at.toISOString()}::timestamptz
    from demand d
    join images on images.id=d.image_id
    join ${modelVersions} on ${modelVersions.id}=d.model_version_id and ${versionCanInfer()}
    where (${modelVersions.artifact}->'inference'->>'area' is distinct from 'dish' or ${dishFramingReadySql()})
      and not exists (select 1 from inference_outcomes o where o.image_id=d.image_id and o.model_version_id=d.model_version_id)
      and not exists (select 1 from inference_tasks where image_id=d.image_id and model_version_id=d.model_version_id and ${taskIsScheduled})
    order by d.model_version_id, d.image_id
    for share of images skip locked
    on conflict (image_id, model_version_id) do update set available_at=excluded.available_at
    where not ${taskIsScheduled}
  `);
}
