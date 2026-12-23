import { randomUUID } from "node:crypto";

import { and, desc, eq, max } from "drizzle-orm";

import {
  ExperimentNotFoundError,
  ReleaseWithoutRecordsError,
} from "../../domain/experiments/errors";
import type { ExperimentRecords } from "../../domain/experiments/read-model";
import {
  type ReleaseRef,
  type ReleaseRequest,
  type ReleaseSnapshot,
  type ResultRelease,
  releaseSnapshotSchema,
  resultReleaseSchema,
} from "../../domain/experiments/releases";
import {
  type Executor,
  inTransaction,
  operationTime,
  queryBatches,
  single,
} from "../infra/db/client";
import {
  experimentResultReleaseImages,
  experimentResultReleases,
  models,
  users,
} from "../infra/db/schema";
import { hasRecords, lockExperiment } from "./records";

const releases = experimentResultReleases;

const releaseColumns = {
  id: releases.id,
  experiment: releases.experimentId,
  version: releases.version,
  label: releases.label,
  note: releases.note,
  createdAt: releases.createdAt,
  createdBy: users.name,
  effectiveVersionId: releases.effectiveVersionId,
};

function toRelease({
  createdAt,
  ...row
}: Omit<ResultRelease, "createdAt"> & { createdAt: Date }): ResultRelease {
  return resultReleaseSchema.parse({
    ...row,
    createdAt: createdAt.toISOString(),
  });
}

/** Everything the experiment's results rest on, read inside the given transaction. */
type ReadRecords = (
  experiment: string,
  db: Executor,
) => Promise<ExperimentRecords | null>;

/**
 * Freezes what the experiment reads now, active or archived, as its next numbered result.
 * `readRecords` is passed in because reading results spans modules this one may not import.
 */
export function publishRelease(
  { experiment, label, note }: ReleaseRequest,
  readRecords: ReadRecords,
  db?: Executor,
  createdBy?: string,
): Promise<ResultRelease> {
  return inTransaction(db, async (tx) => {
    // With both rows held, no record, setting or default version can change between the reads.
    // Annotations and detections still can, and each photograph's are read in one statement.
    const { modelId } = await lockExperiment(experiment, tx);
    await tx
      .select({ id: models.id })
      .from(models)
      .where(eq(models.id, modelId))
      .for("share");
    if (!(await hasRecords(experiment, { units: "all" }, tx)))
      throw new ReleaseWithoutRecordsError(
        "An experiment without images, counts or culture events has no result to release",
      );
    const records = await readRecords(experiment, tx);
    if (!records)
      throw new ExperimentNotFoundError(`Unknown experiment: ${experiment}`);
    const snapshot: ReleaseSnapshot = releaseSnapshotSchema.parse({
      schemaVersion: 1,
      records,
    });
    const { latest } = single(
      await tx
        .select({ latest: max(releases.version) })
        .from(releases)
        .where(eq(releases.experimentId, experiment)),
      "experimentResultReleases",
    );
    const id = randomUUID();
    await tx.insert(releases).values({
      id,
      experimentId: experiment,
      version: (latest ?? 0) + 1,
      label,
      note,
      createdAt: await operationTime(tx),
      createdBy,
      effectiveVersionId: records.effectiveVersionId,
      snapshot,
    });
    // Taken from the snapshot itself, so the images kept are exactly those it counts.
    for (const batch of queryBatches(snapshot.records.images))
      await tx.insert(experimentResultReleaseImages).values(
        batch.map(({ digest, annotationRevisionId }) => ({
          releaseId: id,
          imageId: digest,
          annotationRevisionId,
        })),
      );
    return (await readRelease({ experiment, release: id }, tx))!;
  });
}

/** Newest first, without what each one froze. */
export async function listReleases(
  experiment: string,
  db: Executor,
): Promise<ResultRelease[]> {
  const rows = await db
    .select(releaseColumns)
    .from(releases)
    .leftJoin(users, eq(users.id, releases.createdBy))
    .where(eq(releases.experimentId, experiment))
    .orderBy(desc(releases.version));
  return rows.map(toRelease);
}

function atRelease({ experiment, release }: ReleaseRef) {
  return and(eq(releases.id, release), eq(releases.experimentId, experiment));
}

async function readRelease(
  ref: ReleaseRef,
  db: Executor,
): Promise<ResultRelease | null> {
  const [row] = await db
    .select(releaseColumns)
    .from(releases)
    .leftJoin(users, eq(users.id, releases.createdBy))
    .where(atRelease(ref));
  return row ? toRelease(row) : null;
}

export interface FrozenResult {
  release: ResultRelease;
  records: ExperimentRecords;
}

export async function readFrozenResult(
  ref: ReleaseRef,
  db: Executor,
): Promise<FrozenResult | null> {
  const [row] = await db
    .select({ release: releaseColumns, snapshot: releases.snapshot })
    .from(releases)
    .leftJoin(users, eq(users.id, releases.createdBy))
    .where(atRelease(ref));
  return row
    ? {
        release: toRelease(row.release),
        records: releaseSnapshotSchema.parse(row.snapshot).records,
      }
    : null;
}

export function countReleases(
  experiment: string,
  db: Executor,
): Promise<number> {
  return db.$count(releases, eq(releases.experimentId, experiment));
}
