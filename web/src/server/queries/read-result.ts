import { and, eq, sql } from "drizzle-orm";

import type {
  ExperimentDesign,
  ShownDesign,
} from "../../domain/experiments/read-model";
import {
  type ExperimentResult,
  experimentResult,
  type ResultContext,
} from "../../domain/experiments/result";
import {
  readBy,
  type VersionReadings,
} from "../../domain/experiments/version-preview";
import {
  experimentDesign,
  type KeptResult,
  readArchivedResult,
  readKeptResult,
} from "../experiments/public";
import { atFreshOutcome, detectionIsShown } from "../inference/public";
import { type Executor, inSnapshot } from "../infra/db/client";
import {
  experimentObservationImages,
  inferenceOutcomes,
  inferenceTasks,
  modelVersions,
} from "../infra/db/schema";
import { documentDigest } from "../infra/digest";
import { experimentRecords } from "./experiment-records";

/** `live` is what the experiment reads now, and what it kept once archived. */
export type ResultSource =
  | "live"
  /** As it would read were this version the one it follows. */
  | { candidateVersionId: string }
  | { releaseId: string };

export interface ReadResult {
  result: ExperimentResult;
  /** The release it was kept in. Null when it was worked out just now. */
  release: KeptResult["release"] | null;
}

/**
 * The whole result of an experiment. Everything that shows, exports, compares or explains one reads it
 * here. Null when the experiment has no such result.
 */
export function readResult(
  experiment: string,
  source: ResultSource,
  db?: Executor,
): Promise<ReadResult | null> {
  return inSnapshot(db, async (db) => {
    if (source !== "live" && "releaseId" in source)
      return readKeptResult({ experiment, release: source.releaseId }, db);
    const design = await experimentDesign(experiment, db);
    if (!design) return null;
    const kept = await archivedResult(design, db);
    if (kept) return kept;
    const records = await experimentRecords(design, db);
    return {
      result: experimentResult(
        source === "live"
          ? records
          : readBy(
              records,
              await versionReadings(experiment, source.candidateVersionId, db),
            ),
      ),
      release: null,
    };
  });
}

/** What the experiment reads instead of its records. Null while they can still change. */
export async function archivedResult(
  { experiment }: Pick<ExperimentDesign, "experiment">,
  db: Executor,
): Promise<KeptResult | null> {
  return experiment.archivedAt === null
    ? null
    : readArchivedResult(experiment.id, db);
}

/**
 * The experiment as its page shows it over a kept result: all as the result says, the model included,
 * whose classes and settings may have changed since. Only the model's default version is today's.
 */
export function keptDesign(
  { defaultVersionId }: ExperimentDesign,
  { result: { design } }: KeptResult,
): ShownDesign {
  return { ...design, defaultVersionId };
}

/**
 * Identifies the whole result, down to the revision each number was read from, so that a page can tell
 * whether a later read still agrees with it. Counts that return to what they were are another result.
 */
export function resultContext({ result, release }: ReadResult): ResultContext {
  return { release, fingerprint: documentDigest(result) };
}

async function versionReadings(
  experiment: string,
  version: string,
  db: Executor,
): Promise<VersionReadings> {
  const photo = experimentObservationImages;
  const [[found], read] = await Promise.all([
    db
      .select({ classes: modelVersions.classes })
      .from(modelVersions)
      .where(eq(modelVersions.id, version)),
    db
      .select({
        image: photo.id,
        tally: inferenceOutcomes.tally,
        framingDigest: inferenceOutcomes.framingDigest,
      })
      .from(photo)
      .innerJoin(
        inferenceOutcomes,
        atFreshOutcome(inferenceOutcomes, photo.imageId, sql`${version}::text`),
      )
      .innerJoin(modelVersions, eq(modelVersions.id, version))
      .leftJoin(
        inferenceTasks,
        and(
          eq(inferenceTasks.imageId, photo.imageId),
          eq(inferenceTasks.modelVersionId, version),
        ),
      )
      .where(
        and(
          eq(photo.experimentId, experiment),
          detectionIsShown(sql`${inferenceOutcomes.imageId} is not null`),
        ),
      ),
  ]);
  return {
    version,
    classes: found?.classes ?? [],
    read: new Map(read.map(({ image, ...reading }) => [image, reading])),
  };
}
