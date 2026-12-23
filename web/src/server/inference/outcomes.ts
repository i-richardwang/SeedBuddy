import { and, eq, sql } from "drizzle-orm";

import type { DetectionResult } from "../../domain/detection/schema";
import type { InferenceTarget } from "../../domain/inference/assignments";
import {
  DetectionConflictError,
  DetectionImageNotFoundError,
  DetectionOutcomeInvalidError,
  ProducerMismatchError,
} from "../../domain/inference/errors";
import { sameRuntimeDescriptor } from "../../domain/inference/schema";
import { assertInstanceClasses } from "../../domain/models/classes";
import type { Worker } from "../../domain/workers/schema";
import { canonicalJson } from "../../lib/json/canonical";
import { assertDocumentImage, expectedFraming } from "../images/public";
import type { Executor } from "../infra/db/client";
import { images, inferenceOutcomes, modelVersions } from "../infra/db/schema";
import { lockDetection } from "./lock";

function sameDocument(left: DetectionResult, right: DetectionResult): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

async function assertProducer(
  target: InferenceTarget,
  outcome: DetectionResult,
  worker: Pick<Worker, "runtime">,
  db: Executor,
): Promise<string[]> {
  const { producer } = outcome;
  if (producer.modelVersionId !== target.versionId) {
    throw new ProducerMismatchError(
      `Outcome was produced by ${producer.modelVersionId}, not ${target.versionId}`,
    );
  }
  const [version] = await db
    .select({
      artifact: modelVersions.artifact,
      classes: modelVersions.classes,
    })
    .from(modelVersions)
    .where(eq(modelVersions.id, target.versionId));
  if (!version) {
    throw new ProducerMismatchError(
      `Unknown model version: ${target.versionId}`,
    );
  }
  if (version.artifact?.digest !== producer.artifactDigest) {
    throw new ProducerMismatchError(
      `Outcome was produced by an artifact ${target.versionId} does not have`,
    );
  }
  if (!sameRuntimeDescriptor(worker.runtime, producer.runtime)) {
    throw new ProducerMismatchError(
      "Outcome was produced by a runtime the worker does not advertise",
    );
  }
  return version.classes;
}

export async function validateOutcome(
  target: InferenceTarget,
  outcome: DetectionResult,
  worker: Pick<Worker, "runtime">,
  db: Executor,
): Promise<void> {
  const [image] = await db
    .select({ digest: images.id, width: images.width, height: images.height })
    .from(images)
    .where(eq(images.id, target.digest));
  if (!image) {
    throw new DetectionImageNotFoundError(
      `Image ${target.digest} is not stored`,
    );
  }
  try {
    assertDocumentImage("Outcome", outcome.image, image);
  } catch (error) {
    throw new DetectionOutcomeInvalidError(
      error instanceof Error ? error.message : String(error),
    );
  }
  const classes = await assertProducer(target, outcome, worker, db);
  assertInstanceClasses(classes, outcome.instances, "Outcome");
}

/** The framing this target should be read under now; null while its dish awaits analysis. */
export async function readExpectedFraming(
  target: InferenceTarget,
  db: Executor,
): Promise<string | null> {
  const [row] = await db
    .select({ framing: expectedFraming(images.id, sql`${target.versionId}`) })
    .from(images)
    .where(eq(images.id, target.digest));
  return row?.framing ?? null;
}

/**
 * Records what a version detected under a framing, replacing a detection made under another.
 * Identical replays succeed; a different result for the same framing throws.
 */
export async function storeInferenceOutcome(
  target: InferenceTarget,
  outcome: DetectionResult,
  framingDigest: string,
  at: Date,
  db: Executor,
): Promise<void> {
  await lockDetection(target.digest, target.versionId, db);
  const [stored] = await db
    .select({
      document: inferenceOutcomes.document,
      framingDigest: inferenceOutcomes.framingDigest,
    })
    .from(inferenceOutcomes)
    .where(
      and(
        eq(inferenceOutcomes.imageId, target.digest),
        eq(inferenceOutcomes.modelVersionId, target.versionId),
      ),
    );
  if (stored?.framingDigest === framingDigest) {
    if (!sameDocument(stored.document, outcome))
      throw new DetectionConflictError(target);
    return;
  }
  const values = { framingDigest, document: outcome, recordedAt: at };
  await db
    .insert(inferenceOutcomes)
    .values({
      imageId: target.digest,
      modelVersionId: target.versionId,
      ...values,
    })
    .onConflictDoUpdate({
      target: [inferenceOutcomes.imageId, inferenceOutcomes.modelVersionId],
      set: values,
    });
}
