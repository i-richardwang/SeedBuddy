import { randomUUID } from "node:crypto";

import { and, desc, eq, max } from "drizzle-orm";

import { ReleaseWithoutRecordsError } from "../../domain/experiments/errors";
import type { ExperimentRecords } from "../../domain/experiments/read-model";
import {
  type ReleaseSnapshot,
  readReleaseSnapshot,
  toReleaseSnapshot,
} from "../../domain/experiments/release-snapshot";
import {
  type ReleaseRef,
  type ReleaseRequest,
  type ResultRelease,
  resultReleaseSchema,
} from "../../domain/experiments/releases";
import {
  type ExperimentResult,
  experimentResult,
} from "../../domain/experiments/result";
import {
  type Executor,
  inTransaction,
  operationTime,
  single,
} from "../infra/db/client";
import { experimentResultReleases, experiments } from "../infra/db/schema";
import { keepEvidenceOf, keepLiveEvidence, keptCells } from "./kept-evidence";
import { experimentDesign } from "./read-design";
import {
  authorName,
  hasRecords,
  holdDefaultVersion,
  listManualReadings,
  listUnits,
  lockExperiment,
} from "./records";

const releases = experimentResultReleases;

const releaseColumns = {
  id: releases.id,
  experiment: releases.experimentId,
  version: releases.version,
  kind: releases.kind,
  label: releases.label,
  note: releases.note,
  createdAt: releases.createdAt,
  createdBy: releases.createdBy,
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

/** Everything the experiment's result rests on, with the photographs as `release` kept them. */
export async function keptRecords(
  release: string,
  experiment: string,
  db: Executor,
): Promise<ExperimentRecords> {
  const [design, units, images, manualReadings] = await Promise.all([
    experimentDesign(experiment, db),
    listUnits(experiment, db),
    keptCells(release, experiment, db),
    listManualReadings(experiment, db),
  ]);
  return { ...design!, units, images, manualReadings };
}

/**
 * The one way a result is kept. `keep` stores the photographs' evidence under the release and answers
 * with the result worked out from what it stored, so a release says exactly what its evidence says.
 * The caller holds the experiment's row and the model's default version, so nothing changes in between.
 */
export async function keepResult(
  fields: Pick<
    ResultRelease,
    "experiment" | "kind" | "label" | "note" | "createdBy"
  >,
  keep: (release: string) => Promise<ExperimentResult>,
  db: Executor,
): Promise<ResultRelease> {
  const { experiment, ...rest } = fields;
  const id = randomUUID();
  const result = await keep(id);
  const { latest } = single(
    await db
      .select({ latest: max(releases.version) })
      .from(releases)
      .where(eq(releases.experimentId, experiment)),
    "experimentResultReleases",
  );
  return toRelease(
    single(
      await db
        .insert(releases)
        .values({
          ...rest,
          id,
          experimentId: experiment,
          version: (latest ?? 0) + 1,
          createdAt: await operationTime(db),
          effectiveVersionId: result.design.effectiveVersionId,
          snapshot: toReleaseSnapshot(result),
        })
        .returning(releaseColumns),
      "experimentResultReleases",
    ),
  );
}

/** Keeps what the experiment reads now. */
export function keepToday(experiment: string, db: Executor) {
  return async (release: string): Promise<ExperimentResult> => {
    await keepLiveEvidence(release, experiment, db);
    return experimentResult(await keptRecords(release, experiment, db));
  };
}

/** Publishes what the experiment reads, active or archived, as its next numbered result. */
export function publishRelease(
  { experiment, label, note }: ReleaseRequest,
  db?: Executor,
  createdBy?: string,
): Promise<ResultRelease> {
  return inTransaction(db, async (tx) => {
    // With both rows held, no record, setting or default version can change while the result is kept.
    const { modelId } = await lockExperiment(experiment, tx);
    await holdDefaultVersion(modelId, tx);
    if (!(await hasRecords(experiment, { units: "all" }, tx)))
      throw new ReleaseWithoutRecordsError(
        "An experiment without images, counts or culture events has no result to release",
      );
    const archived = await readArchivedResult(experiment, tx);
    return keepResult(
      {
        experiment,
        kind: "published",
        label,
        note,
        createdBy: await authorName(createdBy, tx),
      },
      archived
        ? async (release) => {
            await keepEvidenceOf(release, archived.release.id, tx);
            return archived.result;
          }
        : keepToday(experiment, tx),
      tx,
    );
  });
}

/** Newest first, without what each one kept. */
export async function listReleases(
  experiment: string,
  db: Executor,
): Promise<ResultRelease[]> {
  const rows = await db
    .select(releaseColumns)
    .from(releases)
    .where(eq(releases.experimentId, experiment))
    .orderBy(desc(releases.version));
  return rows.map(toRelease);
}

export interface KeptResult {
  release: ResultRelease;
  result: ExperimentResult;
}

const keptColumns = { release: releaseColumns, snapshot: releases.snapshot };

function toKept(
  row:
    | {
        release: Parameters<typeof toRelease>[0];
        snapshot: ReleaseSnapshot;
      }
    | undefined,
): KeptResult | null {
  return row
    ? {
        release: toRelease(row.release),
        result: readReleaseSnapshot(row.snapshot),
      }
    : null;
}

export async function readKeptResult(
  { experiment, release }: ReleaseRef,
  db: Executor,
): Promise<KeptResult | null> {
  const [row] = await db
    .select(keptColumns)
    .from(releases)
    .where(
      and(eq(releases.id, release), eq(releases.experimentId, experiment)),
    );
  return toKept(row);
}

/** What an archived experiment reads. Null while it is active, and when it had no records. */
export async function readArchivedResult(
  experiment: string,
  db: Executor,
): Promise<KeptResult | null> {
  const [row] = await db
    .select(keptColumns)
    .from(experiments)
    .innerJoin(releases, eq(releases.id, experiments.archivedReleaseId))
    .where(eq(experiments.id, experiment));
  return toKept(row);
}

export function countReleases(
  experiment: string,
  db: Executor,
): Promise<number> {
  return db.$count(releases, eq(releases.experimentId, experiment));
}
