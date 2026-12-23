import { createHash } from "node:crypto";

import { eq } from "drizzle-orm";

import type { ModelArea } from "../../domain/models/area";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import type { ModelVersion } from "../../domain/models/schema";
import {
  DEFAULT_MODEL_ANNOTATION,
  DEFAULT_MODEL_AREA,
} from "../../domain/models/schema";
import { STANDARD_RECIPE } from "../../domain/training/recipes";
import { database, operationTime, transaction } from "../infra/db/client";
import {
  trainingJobs,
  trainingRecords,
  trainingSnapshots,
} from "../infra/db/schema";
import {
  readCurrentVersionId,
  registerModel,
  registerModelVersion,
  requireModel,
  setCurrentVersion,
} from "../models/registry";

type RunnableVersion = Exclude<ModelVersion, { artifact: null }>;
export function seedVersion() {
  return singleClassVersion(SEED_DETECTOR.id, "test-v1");
}
export async function singleClassVersion(
  modelId: string,
  slug: string,
  createdAt = "2026-08-26T01:00:00.000Z",
): Promise<RunnableVersion> {
  const db = await database();
  if (modelId !== SEED_DETECTOR.id)
    await registerModel(
      {
        ...SEED_DETECTOR,
        id: modelId,
        name: `${modelId} detector`,
        area: DEFAULT_MODEL_AREA,
        numeratorClasses: SEED_DETECTOR.classes,
        denominatorClasses: SEED_DETECTOR.classes,
        annotation: DEFAULT_MODEL_ANNOTATION,
      },
      db,
    );
  const version = await registerTrainedVersion(
    modelId,
    slug,
    "image",
    createdAt,
    ["ungerminated"],
  );
  if ((await readCurrentVersionId(modelId, db)) === null)
    await setCurrentVersion({ model: modelId, version: version.id });
  return version;
}

export async function registerTrainedVersion(
  modelId: string,
  slug = "yolo-v1",
  area: ModelArea = "image",
  createdAt = "2026-08-27T02:00:00.000Z",
  selectedClasses?: string[],
): Promise<RunnableVersion> {
  const snapshotId = `${modelId}.${slug}.snapshot`;
  const runId = `${modelId}.${slug}.run`;
  const { classes } = await requireModel(modelId, await database());
  const value: ModelVersion = {
    retiredAt: null,
    id: `${modelId}.${slug}`,
    modelId,
    classes: selectedClasses ?? classes,
    createdAt,
    source: {
      kind: "training_run",
      trainingRunId: runId,
      trainingAttempt: 1,
      snapshotId: snapshotId,
    },
    artifact: {
      kind: "ultralytics",
      digest: createHash("sha256").update(`${modelId}.${slug}`).digest("hex"),
      weights: { digest: "c".repeat(64), bytes: 10 },
      inference: {
        confidence: 0.4,
        imageSize: 768,
        maxDetections: 500,
        endToEnd: false,
        area,
      },
      validation: {
        precision: 0.6,
        recall: 0.5,
        map50: 0.8,
        map50To95: 0.4,
        fitness: 0.44,
      },
      training: STANDARD_RECIPE,
    },
  };
  return transaction(async (db) => {
    await db
      .insert(trainingSnapshots)
      .values({
        id: snapshotId,

        modelId,
        classes,
        area,
        createdAt: await operationTime(db),
      })
      .onConflictDoNothing();
    await db
      .insert(trainingRecords)
      .values({
        id: runId,
        modelId,
        snapshotId,
        kind: "managed",
        trainMembershipKnown: true,
        recipe: STANDARD_RECIPE,
        createdAt: new Date(value.createdAt),
      })
      .onConflictDoNothing();
    await db
      .insert(trainingJobs)
      .values({
        id: runId,
        modelId,
        attempt: 1,
        status: "queued",
      })
      .onConflictDoNothing();
    const version = await registerModelVersion(value, db, {
      weightsKey: `model-weights/${value.artifact.weights.digest}`,
      trainingRecordId: runId,
      selectedEpoch: null,
    });
    await db
      .update(trainingJobs)
      .set({ status: "succeeded", modelVersionId: version.id })
      .where(eq(trainingJobs.id, runId));
    if (!version.artifact) throw new Error("Expected runnable version");
    return version;
  });
}

export async function trainedVersion(
  modelId: string,
  classes: string[] = SEED_DETECTOR.classes,
): Promise<RunnableVersion> {
  const db = await database();
  await registerModel(
    {
      id: modelId,
      name: `${modelId} detector`,
      classes,
      numeratorClasses: classes,
      denominatorClasses: classes,
      area: DEFAULT_MODEL_AREA,
      annotation: DEFAULT_MODEL_ANNOTATION,
    },
    db,
  );
  const version = await registerTrainedVersion(modelId);
  await setCurrentVersion({ model: modelId, version: version.id });
  return version;
}
