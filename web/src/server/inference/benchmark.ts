import { type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { dishMates } from "../images/public";
import { modelVersions } from "../infra/db/schema";
import { versionCanInfer } from "./reading-sql";

export function unknownTrainingMembership(version: {
  trainingRecordId: SQLWrapper;
}) {
  return sql`exists(select 1 from training_records r where r.id=${version.trainingRecordId} and not r.train_membership_known)`;
}

const trained = sql`(select record_id, image_id from training_record_train_images
  union all select r.id, i.image_id from training_records r
  join training_snapshot_images i on i.snapshot_id=r.snapshot_id and i.split='train')`;
const candidate = alias(modelVersions, "c");

/**
 * The validation samples that are news to a candidate and to the current version: neither trained on
 * the photograph, nor on another one of its dish. Both inference demand and version scoring use the
 * same live ground truth.
 */
export const validationBenchmark = sql`
  select c.id as candidate_id, m.id as model_id, m.current_version_id, m.classes,
         s.image_id, s.filename, a.tally
  from model_versions c
  join models m on m.id=c.model_id
  left join model_versions current on current.id=m.current_version_id
  join model_samples s on s.model_id=m.id and s.split='val'
  join annotation_heads a on a.model_id=m.id and a.image_id=s.image_id and a.complete
  where ${versionCanInfer(candidate)} and m.current_version_id is distinct from c.id
    and not exists (select 1 from ${trained} seen
      where seen.record_id in (c.training_record_id, current.training_record_id)
        and seen.image_id=s.image_id)
    and not exists (select 1 from ${trained} seen, ${dishMates}
      where seen.record_id in (c.training_record_id, current.training_record_id)
        and own.image_id=seen.image_id and mate.image_id=s.image_id)
`;
