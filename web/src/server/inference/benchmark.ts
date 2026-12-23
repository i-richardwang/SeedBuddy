import { type SQLWrapper, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { modelVersions } from "../infra/db/schema";
import { versionCanInfer } from "./reading-sql";

interface MembershipSource {
  trainingRecordId: SQLWrapper;
}
export function unknownTrainingMembership(version: MembershipSource) {
  return sql`exists(select 1 from training_records r where r.id=${version.trainingRecordId} and not r.train_membership_known)`;
}
export function trainedOn(version: MembershipSource, digest: SQLWrapper) {
  return sql`(exists(select 1 from training_record_train_images i where i.record_id=${version.trainingRecordId} and i.image_id=${digest})
    or exists(select 1 from training_records r join training_snapshot_images i on i.snapshot_id=r.snapshot_id
      where r.id=${version.trainingRecordId} and i.image_id=${digest} and i.split='train'))`;
}
const candidate = alias(modelVersions, "c");
const current = alias(modelVersions, "current");

// Both inference demand and version scoring use the same live ground truth.
export const validationBenchmark = sql`
  select c.id as candidate_id, m.id as model_id, m.current_version_id, m.classes,
         s.image_id, s.filename, a.tally
  from model_versions c
  join models m on m.id=c.model_id
  left join model_versions current on current.id=m.current_version_id
  join model_samples s on s.model_id=m.id and s.split='val'
  join annotation_heads a on a.model_id=m.id and a.image_id=s.image_id and a.complete
  where ${versionCanInfer(candidate)} and m.current_version_id is distinct from c.id
    and not ${trainedOn(candidate, sql`s.image_id`)}
    and not ${trainedOn(current, sql`s.image_id`)}
`;
