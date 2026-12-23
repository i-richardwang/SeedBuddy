import { randomUUID } from "node:crypto";

import { desc, eq, sql } from "drizzle-orm";

import { unansweredClasses } from "../../domain/experiments/cell-reading";
import { unitIsOnBench } from "../../domain/experiments/culture-events";
import { ManualReadingConflictError } from "../../domain/experiments/errors";
import { requiredManualClasses } from "../../domain/experiments/measurement";
import type { Unit } from "../../domain/experiments/read-model";
import type {
  ManualReading,
  ManualReadingEntry,
  ManualReadingsRequest,
  ManualRevision,
} from "../../domain/experiments/schema";
import { sameTally, type Tally } from "../../domain/models/classes";
import { ClassInvalidError } from "../../domain/models/errors";
import {
  type Executor,
  inTransaction,
  operationTime,
} from "../infra/db/client";
import {
  experimentManualReadingRevisions,
  experimentManualReadings,
  users,
} from "../infra/db/schema";
import { requireModel } from "../models/public";
import {
  assertExperimentActive,
  listManualReadings,
  listObservations,
  type RecordScope,
  recordsIn,
  requireObservation,
  requireUnits,
} from "./records";

// A manual tally answers each required class itself: leaving one out does not mean zero.
function checkTally(
  tally: Tally,
  required: readonly string[],
  modelClasses: readonly string[],
  unitCode: string,
): void {
  const unknown = Object.keys(tally).filter(
    (name) => !modelClasses.includes(name),
  );
  if (unknown.length > 0) {
    throw new ClassInvalidError(
      `The model does not recognize ${unknown.length === 1 ? "class" : "classes"} counted for ${unitCode}: ${unknown.join(", ")}`,
    );
  }
  const unanswered = unansweredClasses(tally, required);
  if (unanswered.length > 0) {
    throw new ManualReadingConflictError(
      `The count for ${unitCode} leaves out ${unanswered.length === 1 ? "a class" : "classes"} this day needs: ${unanswered.join(", ")}`,
    );
  }
}

/** An entry that names the count it replaces must not replace another one unseen. */
function refuseOvertaken(
  entries: readonly ManualReadingEntry[],
  standing: ReadonlyMap<string, ManualReading>,
  units: ReadonlyMap<string, Unit>,
): void {
  const overtaken = entries
    .filter(
      ({ unit, expectedRevisionId }) =>
        expectedRevisionId !== undefined &&
        expectedRevisionId !== (standing.get(unit)?.revisionId ?? null),
    )
    .map(({ unit }) => units.get(unit)!);
  if (overtaken.length > 0) {
    throw new ManualReadingConflictError(
      `Someone else changed the counts for ${overtaken.map(({ code }) => code).join(", ")}; read them again before replacing them`,
      overtaken.map(({ id, code }) => ({ id, code })),
    );
  }
}

/** Adds to each unit's history and moves what stands with it. The caller holds the experiment's lock. */
async function appendRevisions(
  day: { experimentId: string; observationId: string },
  entries: readonly ManualReadingEntry[],
  recordedBy: string | undefined,
  db: Executor,
): Promise<void> {
  const revisions = experimentManualReadingRevisions;
  const heads = experimentManualReadings;
  const inDay = {
    units: { units: entries.map(({ unit }) => unit) },
    observation: day.observationId,
  };
  // After a withdrawal nothing stands, yet the next count still follows it.
  const latest = new Map(
    (
      await db
        .selectDistinctOn([revisions.unitId], {
          unit: revisions.unitId,
          id: revisions.id,
        })
        .from(revisions)
        .where(recordsIn(revisions, day.experimentId, inDay))
        .orderBy(revisions.unitId, desc(revisions.sequence))
    ).map(({ unit, id }) => [unit, id]),
  );
  const recordedAt = await operationTime(db);
  const added = entries.map(({ unit, tally }) => ({
    id: randomUUID(),
    parentRevisionId: latest.get(unit) ?? null,
    ...day,
    unitId: unit,
    tally,
    recordedAt,
    recordedBy,
  }));
  await db.insert(revisions).values(added);
  const counted = added.filter(({ tally }) => tally !== null);
  const withdrawn = added.filter(({ tally }) => tally === null);
  if (counted.length > 0) {
    await db
      .insert(heads)
      .values(
        counted.map(({ id, unitId }) => ({ ...day, unitId, revisionId: id })),
      )
      .onConflictDoUpdate({
        target: [heads.experimentId, heads.unitId, heads.observationId],
        set: { revisionId: sql`excluded.revision_id` },
      });
  }
  if (withdrawn.length > 0) {
    await db.delete(heads).where(
      recordsIn(heads, day.experimentId, {
        units: { units: withdrawn.map(({ unitId }) => unitId) },
        observation: day.observationId,
      }),
    );
  }
}

/** Every manual count of the units on a day, newest first, by unit. */
export async function manualReadingHistory(
  experimentId: string,
  scope: Required<RecordScope>,
  db: Executor,
): Promise<Map<string, ManualRevision[]>> {
  const revisions = experimentManualReadingRevisions;
  const rows = await db
    .select({
      unit: revisions.unitId,
      id: revisions.id,
      number:
        sql<number>`row_number() over (partition by ${revisions.unitId}, ${revisions.observationId} order by ${revisions.sequence})`
          .mapWith(Number)
          .as("number"),
      tally: revisions.tally,
      recordedAt: revisions.recordedAt,
      recordedBy: users.name,
    })
    .from(revisions)
    .leftJoin(users, eq(users.id, revisions.recordedBy))
    .where(recordsIn(revisions, experimentId, scope))
    .orderBy(revisions.unitId, desc(revisions.sequence));
  const history = new Map<string, ManualRevision[]>();
  for (const { unit, recordedAt, ...revision } of rows) {
    const entries = history.get(unit) ?? [];
    entries.push({ ...revision, recordedAt: recordedAt.toISOString() });
    history.set(unit, entries);
  }
  return history;
}

export async function recordManualReadings(
  value: ManualReadingsRequest,
  db?: Executor,
  recordedBy?: string,
): Promise<ManualReading[]> {
  const {
    experiment: experimentId,
    observation: observationId,
    readings: entries,
  } = value;
  return inTransaction(db, async (db) => {
    const experiment = await assertExperimentActive(experimentId, db);
    const observations = await listObservations(experimentId, db);
    const observation = requireObservation(observations, observationId);
    const model = await requireModel(experiment.modelId, db);
    const units = await requireUnits(
      experimentId,
      entries.map((entry) => entry.unit),
      db,
    );
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    const standing = new Map(
      (
        await listManualReadings(experimentId, db, {
          units: { units: [...byId.keys()] },
          observation: observationId,
        })
      ).map((reading) => [reading.unit, reading]),
    );
    refuseOvertaken(entries, standing, byId);
    const counted = entries.flatMap((entry) =>
      entry.tally ? [{ unit: byId.get(entry.unit)!, tally: entry.tally }] : [],
    );
    const unavailable = counted.filter(
      ({ unit }) => !unitIsOnBench(unit.events, observations, observation),
    );
    if (unavailable.length > 0) {
      throw new ManualReadingConflictError(
        `Counts cannot be entered for units that left the bench before this observation: ${unavailable.map(({ unit }) => unit.code).join(", ")}`,
      );
    }
    const required = requiredManualClasses(experiment.measurement, observation);
    for (const { unit, tally } of counted) {
      checkTally(tally, required, model.classes, unit.code);
    }

    const changed = entries.filter(({ unit, tally }) => {
      const held = standing.get(unit)?.tally ?? null;
      return held && tally ? !sameTally(held, tally) : held !== tally;
    });
    if (changed.length > 0) {
      await appendRevisions(
        { experimentId, observationId },
        changed,
        recordedBy,
        db,
      );
    }
    return listManualReadings(experimentId, db, {
      units: "all",
      observation: observationId,
    });
  });
}
