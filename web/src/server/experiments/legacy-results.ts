import { asc, eq, isNotNull, sql } from "drizzle-orm";

import type { LegacyDayClasses } from "../../domain/experiments/analysis";
import type { ExperimentRecords } from "../../domain/experiments/read-model";
import {
  type ExperimentResult,
  experimentResult,
} from "../../domain/experiments/result";
import { sameClasses } from "../../domain/models/classes";
import type { Executor } from "../infra/db/client";
import {
  experimentObservations,
  experiments,
  legacyArchivedImagePins,
} from "../infra/db/schema";
import { keepLegacyPins, keepLiveEvidence } from "./kept-evidence";
import { hasRecords, holdDefaultVersion, lockExperiment } from "./records";
import { keepResult, keptRecords } from "./releases";

const days = experimentObservations;

/** Advisory lock key ("seed" / "lgcy"), so that servers starting together take turns. */
const UPGRADE_LOCK_CLASS = 0x73656564;
const UPGRADE_LOCK_OBJECT = 0x6c676379;

/**
 * Keeps the results of experiments from before one measurement held for all of their days: once,
 * after the database is migrated and before anything is served. Each day used to count classes of its
 * own, which the migrated measurement cannot repeat. So every archived experiment gets a release of
 * what it showed, and so does every active one with a day that counted anything else than it does now.
 *
 * An experiment is done once its days name no classes, in the transaction that keeps its release. So
 * this can run again, stop halfway and run on several servers, and it asks one question of a database
 * with nothing left to do.
 */
export async function upgradeLegacyResults(db: Executor): Promise<void> {
  // Every archived experiment with records is among these, since every day used to name its classes.
  const waiting = await db
    .selectDistinct({ id: days.experimentId })
    .from(days)
    .where(isNotNull(days.legacyCountedClasses));
  for (const { id } of waiting)
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${UPGRADE_LOCK_CLASS}::int4, ${UPGRADE_LOCK_OBJECT}::int4)`,
      );
      await upgradeExperiment(id, tx);
    });
}

async function upgradeExperiment(
  experiment: string,
  db: Executor,
): Promise<void> {
  const { archivedAt, measurement, modelId } = await lockExperiment(
    experiment,
    db,
  );
  const named = await db
    .select({ id: days.id, classes: days.legacyCountedClasses })
    .from(days)
    .where(eq(days.experimentId, experiment))
    .orderBy(asc(days.observedOn));
  const legacy = named.flatMap(({ id, classes }) =>
    classes ? [{ id, classes }] : [],
  );
  // Another server was faster.
  if (legacy.length === 0) return;
  await holdDefaultVersion(modelId, db);
  const archived = archivedAt !== null;
  const moves = legacy.some(
    ({ classes }) => !sameClasses(classes, measurement.numeratorClasses),
  );
  if (
    (archived || moves) &&
    (await hasRecords(experiment, { units: "all" }, db))
  ) {
    const keepEvidence = archived ? keepLegacyPins : keepLiveEvidence;
    const { id } = await keepResult(
      {
        experiment,
        kind: "upgraded",
        label: "Pre-upgrade",
        note: "",
        createdBy: null,
      },
      async (release) => {
        await keepEvidence(release, experiment, db);
        return legacyResult(await keptRecords(release, experiment, db), legacy);
      },
      db,
    );
    if (archived)
      await db
        .update(experiments)
        .set({ archivedReleaseId: id })
        .where(eq(experiments.id, experiment));
  }
  await db
    .update(days)
    .set({ legacyCountedClasses: null })
    .where(eq(days.experimentId, experiment));
  await db
    .delete(legacyArchivedImagePins)
    .where(eq(legacyArchivedImagePins.experimentId, experiment));
}

/**
 * What the experiment showed: each day counted its own classes, and every rate divided by the first
 * day's classes, read on the day a unit took its baseline.
 */
function legacyResult(
  records: ExperimentRecords,
  legacy: readonly { id: string; classes: string[] }[],
): ExperimentResult {
  const classes: LegacyDayClasses = new Map(
    legacy.map((day) => [day.id, day.classes]),
  );
  return experimentResult(
    {
      ...records,
      experiment: {
        ...records.experiment,
        measurement: {
          baselineMode: "measured_day",
          numeratorClasses: legacy.at(-1)!.classes,
          denominatorClasses: legacy[0]!.classes,
        },
      },
    },
    classes,
  );
}
