import { eq } from "drizzle-orm";

import { ExperimentRetiredPinError } from "../../domain/experiments/errors";
import type {
  ExperimentRef,
  ExperimentVersionPin,
  ReopenExperiment,
} from "../../domain/experiments/schema";
import { ModelVersionNotFoundError } from "../../domain/models/errors";
import {
  type Executor,
  inTransaction,
  operationTime,
  single,
} from "../infra/db/client";
import { experiments } from "../infra/db/schema";
import { inferenceDemandChanged } from "../infra/demand";
import { readModelVersion } from "../models/public";
import {
  assertExperimentActive,
  authorName,
  hasRecords,
  holdDefaultVersion,
  lockExperiment,
  toExperimentSetup,
} from "./records";
import { keepResult, keepToday } from "./releases";

async function writeLifecycle(
  experiment: string,
  changes: Pick<
    Partial<typeof experiments.$inferInsert>,
    "archivedAt" | "archivedReleaseId" | "pinnedVersionId"
  >,
  db: Executor,
) {
  const row = single(
    await db
      .update(experiments)
      .set(changes)
      .where(eq(experiments.id, experiment))
      .returning(),
    "experiments",
  );
  inferenceDemandChanged(db);
  return toExperimentSetup(row);
}

/**
 * Archives an experiment and keeps its result as a release, which it reads until it is reopened: later
 * changes to a shared photograph or the default version pass it by. One without records has no result,
 * so it is only put away.
 */
export function archiveExperiment(
  { experiment }: ExperimentRef,
  db?: Executor,
  archivedBy?: string,
) {
  return inTransaction(db, async (tx) => {
    const current = await assertExperimentActive(experiment, tx);
    const defaultVersion = await holdDefaultVersion(current.modelId, tx);
    const archivedAt = await operationTime(tx);
    if (!(await hasRecords(experiment, { units: "all" }, tx)))
      return writeLifecycle(experiment, { archivedAt }, tx);
    // Set first, so that the release describes the experiment as archived.
    const archived = await writeLifecycle(
      experiment,
      {
        archivedAt,
        pinnedVersionId: current.pinnedVersionId ?? defaultVersion,
      },
      tx,
    );
    const { id } = await keepResult(
      {
        experiment,
        kind: "archived",
        label: "Archived",
        note: "",
        createdBy: await authorName(archivedBy, tx),
      },
      keepToday(experiment, tx),
      tx,
    );
    await tx
      .update(experiments)
      .set({ archivedReleaseId: id })
      .where(eq(experiments.id, experiment));
    return archived;
  });
}

/** The release archiving made stays, like every other. */
export function unarchiveExperiment(
  { experiment, followDefault = false }: ReopenExperiment,
  db?: Executor,
) {
  return inTransaction(db, async (tx) => {
    const current = await lockExperiment(experiment, tx);
    if (current.archivedAt === null) return current;
    return writeLifecycle(
      experiment,
      {
        archivedAt: null,
        archivedReleaseId: null,
        ...(followDefault && { pinnedVersionId: null }),
      },
      tx,
    );
  });
}

export function setExperimentVersionPin(
  { experiment, versionId }: ExperimentVersionPin,
  db?: Executor,
) {
  return inTransaction(db, async (tx) => {
    const current = await assertExperimentActive(experiment, tx);
    if (current.pinnedVersionId === versionId) return current;
    if (versionId !== null) {
      await holdDefaultVersion(current.modelId, tx);
      const version = await readModelVersion(versionId, tx);
      if (version?.modelId !== current.modelId)
        throw new ModelVersionNotFoundError(
          `Unknown version for ${current.modelId}: ${versionId}`,
        );
      if (!version.artifact || version.retiredAt)
        throw new ExperimentRetiredPinError(
          `Cannot pin a retired version: ${versionId}`,
        );
    }
    return writeLifecycle(experiment, { pinnedVersionId: versionId }, tx);
  });
}
