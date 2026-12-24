import { STANDARD_RECIPE } from "../../domain/training/recipes";
import type { AttemptOwner } from "../../domain/workers/schema";
import { listReviewedRecords } from "../corpus/public";
import { database, operationTime, transaction } from "../infra/db/client";
import { lockCorpus } from "../models/public";
import { createTrainingSnapshot } from "../training/snapshots";
import { reviewedCorpus as reviewed } from "./corpus";
import { singleClassVersion } from "./models";
import { recordTestHeartbeat, trainingHeartbeat } from "./workers";

export const CONTENTS = ["first-image", "second-image"];

export async function trainingModel(name: string) {
  const { version } = await reviewed(
    `${name}-samples`,
    CONTENTS,
    await singleClassVersion(name, "training-v1"),
  );
  return version.modelId;
}

export function freezeSamples(modelId: string, tags: string[] = []) {
  return transaction(async (db) => {
    const model = await lockCorpus(modelId, db);
    return createTrainingSnapshot(
      model,
      await listReviewedRecords(modelId, db, tags),
      await operationTime(db),
      db,
    );
  });
}

export function owner(
  workerId: string,
  sessionId = `session-${workerId}`,
  attempt = 1,
) {
  return { workerId, sessionId, attempt };
}

export async function trainer(workerId: string, at?: Date) {
  const identity = owner(workerId);
  await recordTestHeartbeat(
    trainingHeartbeat(identity, await operationTime(await database(), at)),
    at,
  );
  return identity;
}

/** Heartbeats as the worker training this run, and returns whether it still holds the run. */
export async function trainerHolds(
  runId: string,
  { attempt, ...identity }: AttemptOwner,
  at?: Date,
) {
  const startedAt = await operationTime(await database(), at);
  const receipt = await recordTestHeartbeat(
    {
      ...trainingHeartbeat(identity, startedAt),
      activeWork: { kind: "training", runId, attempt },
    },
    at,
  );
  return receipt.activeWorkHeld;
}

export const recipe = {
  ...STANDARD_RECIPE,
  parameters: {
    ...STANDARD_RECIPE.parameters,
    epochs: 3,
    imgsz: 768,
    batch: 4,
  },
};

export function epochReport(epoch: number) {
  return {
    epoch,
    train: {
      box: 1.5 / epoch,
      classification: 2 / epoch,
      regression: 1 / epoch,
    },
    val: {
      box: 1.6 / epoch,
      classification: 2.1 / epoch,
      regression: 1.1 / epoch,
    },
    precision: 0.2 * epoch,
    recall: 0.25 * epoch,
    map50: 0.3 * epoch,
    map50To95: 0.1 * epoch,
    fitness: 0.12 * epoch,
    learningRate: 0.001,
  };
}

export const publication = {
  schemaVersion: 1 as const,
  weights: "weights/best.pt" as const,
  inference: {
    ready: true as const,
    confidence: 0.42,
    imageSize: 768,
    maxDetections: 500,
    endToEnd: false,
  },
  validation: {
    precision: 0.5,
    recall: 0.4,
    map50: 0.8,
    map50To95: 0.4,
    fitness: 0.44,
  },
  training: {
    baseModel: recipe.baseModel,
    parameters: recipe.parameters,
    runtime: recipe.runtime,
  },
};
