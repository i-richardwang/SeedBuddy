import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { compareVersions } from "../../domain/models/comparison";
import type { VersionComparisonDetail } from "../../domain/models/read-model";
import {
  unknownTrainingMembership,
  versionCanInfer,
} from "../inference/public";
import { snapshot } from "../infra/db/client";
import { models, modelVersions } from "../infra/db/schema";
import {
  countSharedUnitLeakage,
  findVersionComparisons,
} from "./find-version-comparisons";
import { versionImpact } from "./version-impact";

export async function versionComparisonDetail(
  modelId: string,
  versionId: string,
): Promise<VersionComparisonDetail | null> {
  return snapshot(async (db) => {
    const current = alias(modelVersions, "current_version");
    const [version] = await db
      .select({
        current: models.currentVersionId,
        classes: models.classes,
        found: modelVersions.classes,
        unknownTrainingOverlap: sql<boolean>`coalesce(${unknownTrainingMembership(modelVersions)} or ${unknownTrainingMembership(current)}, false)`,
      })
      .from(modelVersions)
      .innerJoin(models, eq(models.id, modelVersions.modelId))
      .leftJoin(current, eq(current.id, models.currentVersionId))
      .where(
        and(
          eq(modelVersions.modelId, modelId),
          eq(modelVersions.id, versionId),
          versionCanInfer(),
        ),
      );
    if (!version || version.current === versionId) return null;
    const [comparisons, sharedUnitLeakageCount, impact] = await Promise.all([
      findVersionComparisons(modelId, versionId, db),
      countSharedUnitLeakage(modelId, versionId, db),
      versionImpact(modelId, { id: versionId, classes: version.found }, db),
    ]);
    return {
      ...(comparisons.get(versionId) ??
        compareVersions(version.classes, version.current, [])),
      unknownTrainingOverlap: version.unknownTrainingOverlap,
      sharedUnitLeakageCount,
      impact,
    };
  });
}
