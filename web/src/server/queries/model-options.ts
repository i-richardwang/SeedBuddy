import { and, desc, eq } from "drizzle-orm";

import { versionCanInfer } from "../inference/public";
import { database, type Executor } from "../infra/db/client";
import { models, modelVersions } from "../infra/db/schema";

export async function modelOptions(db?: Executor) {
  db ??= await database();
  return db
    .select({
      id: models.id,
      name: models.name,
      classes: models.classes,
      numeratorClasses: models.numeratorClasses,
      denominatorClasses: models.denominatorClasses,
      currentVersionId: models.currentVersionId,
    })
    .from(models)
    .orderBy(models.id);
}
export async function versionOptions(modelId: string, db: Executor) {
  return db
    .select({ id: modelVersions.id })
    .from(modelVersions)
    .where(and(eq(modelVersions.modelId, modelId), versionCanInfer()))
    .orderBy(desc(modelVersions.createdAt), desc(modelVersions.id));
}
