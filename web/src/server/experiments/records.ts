import {
  and,
  asc,
  count,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  lte,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";

import {
  CULTURE_EVENT_TYPES,
  type CultureEvent,
  cultureEventExcludesFromAnalysis,
  cultureEventSchema,
  TERMINAL_CULTURE_EVENT_TYPES,
} from "../../domain/experiments/culture-events";
import {
  ExperimentArchivedError,
  ExperimentNotFoundError,
  ObservationNotFoundError,
  TreatmentNotFoundError,
  UnitNotFoundError,
  UnitSelectionConflictError,
} from "../../domain/experiments/errors";
import type { Measurement } from "../../domain/experiments/measurement";
import type { Unit } from "../../domain/experiments/read-model";
import {
  type Experiment,
  type ExperimentObservation,
  experimentObservationSchema,
  experimentSchema,
  type ManualReading,
  manualReadingSchema,
  type Treatment,
  treatmentSchema,
  type UnitSelection,
} from "../../domain/experiments/schema";
import { among, type Executor, single } from "../infra/db/client";
import {
  experimentCultureEvents,
  experimentManualReadingRevisions,
  experimentManualReadings,
  experimentObservationImages,
  experimentObservations,
  experiments,
  experimentTreatments,
  experimentUnits,
  manualReadingHeads,
  models,
  users,
} from "../infra/db/schema";

/** The columns of one baseline mode; the others stay null. */
export function measurementColumns(measurement: Measurement) {
  const { baselineMode, numeratorClasses } = measurement;
  return {
    baselineMode,
    numeratorClasses,
    ...(measurement.baselineMode === "fixed_count"
      ? {
          denominatorClasses: null,
          defaultInitialCount: measurement.defaultInitialCount,
        }
      : {
          denominatorClasses: measurement.denominatorClasses,
          defaultInitialCount: null,
        }),
  };
}

export function toExperiment(row: typeof experiments.$inferSelect): Experiment {
  return experimentSchema.parse({
    id: row.id,
    name: row.name,
    modelId: row.modelId,
    pinnedVersionId: row.pinnedVersionId,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    plantMaterial: row.plantMaterial,
    explantType: row.explantType,
    baseMedium: row.baseMedium,
    notes: row.notes,
    inoculatedOn: row.inoculatedOn,
    countsUnclear: row.countsUnclear,
    measurement: {
      baselineMode: row.baselineMode,
      numeratorClasses: row.numeratorClasses,
      ...(row.baselineMode === "fixed_count"
        ? { defaultInitialCount: row.defaultInitialCount }
        : { denominatorClasses: row.denominatorClasses }),
    },
    createdAt: row.createdAt.toISOString(),
  });
}

export function toTreatment(
  row: typeof experimentTreatments.$inferSelect,
): Treatment {
  return treatmentSchema.parse({
    id: row.id,
    name: row.name,
    factor: row.factor ?? null,
    note: row.note,
    position: row.position,
  });
}

export function toUnit(
  row: typeof experimentUnits.$inferSelect,
  events: CultureEvent[] = [],
): Unit {
  return {
    id: row.id,
    code: row.code,
    treatment: row.treatmentId,
    events,
    baseline: row.baselineObservationId,
    initialCount: row.initialCount,
  };
}

export function toCultureEvent(
  row: typeof experimentCultureEvents.$inferSelect,
): CultureEvent {
  return cultureEventSchema.parse({
    id: row.id,
    type: row.type,
    observation: row.observationId,
    recordedAt: row.recordedAt.toISOString(),
  });
}

export async function readExperimentRecord(
  experimentId: string,
  db: Executor,
): Promise<Experiment | null> {
  const [row] = await db
    .select()
    .from(experiments)
    .where(eq(experiments.id, experimentId));
  return row ? toExperiment(row) : null;
}

export async function lockExperiment(
  experimentId: string,
  db: Executor,
): Promise<Experiment> {
  const [locked] = await db
    .select()
    .from(experiments)
    .where(eq(experiments.id, experimentId))
    .for("update");
  if (!locked) {
    throw new ExperimentNotFoundError(`Unknown experiment: ${experimentId}`);
  }
  return toExperiment(locked);
}

/** The model's default version. Neither it nor another version's standing changes until `db` commits. */
export async function holdDefaultVersion(
  modelId: string,
  db: Executor,
): Promise<string | null> {
  const { version } = single(
    await db
      .select({ version: models.currentVersionId })
      .from(models)
      .where(eq(models.id, modelId))
      .for("share"),
    "models",
  );
  return version;
}

export async function assertExperimentActive(
  experimentId: string,
  db: Executor,
) {
  const experiment = await lockExperiment(experimentId, db);
  if (experiment.archivedAt !== null)
    throw new ExperimentArchivedError(
      "Reopen the experiment before editing its records",
    );
  return experiment;
}

export async function listTreatments(
  experimentId: string,
  db: Executor,
): Promise<Treatment[]> {
  const rows = await db
    .select()
    .from(experimentTreatments)
    .where(eq(experimentTreatments.experimentId, experimentId))
    .orderBy(asc(experimentTreatments.position));
  return rows.map(toTreatment);
}

export function atTreatment(experimentId: string, treatmentId: string) {
  return and(
    eq(experimentTreatments.experimentId, experimentId),
    eq(experimentTreatments.id, treatmentId),
  );
}

export function atUnit(experimentId: string, unitId: string) {
  return and(
    eq(experimentUnits.experimentId, experimentId),
    eq(experimentUnits.id, unitId),
  );
}

export function atObservation(experimentId: string, observationId: string) {
  return and(
    eq(experimentObservations.experimentId, experimentId),
    eq(experimentObservations.id, observationId),
  );
}

export type UnitScope =
  "all" | { treatment: string } | { units: readonly string[] };

export interface RecordScope {
  units: UnitScope;
  observation?: string;
}

function unitsIn(
  experimentId: string,
  column: AnyPgColumn,
  scope: UnitScope,
): SQL | undefined {
  if (scope === "all") return undefined;
  if ("units" in scope) return among(column, scope.units);
  return sql`${column} in (select ${experimentUnits.id} from ${experimentUnits} where ${unitRowsIn(experimentId, scope)})`;
}

type UnitDayTable =
  | typeof experimentObservationImages
  | typeof experimentManualReadings
  | typeof experimentCultureEvents;

/** Any relation with one row per unit and observation. */
interface UnitDayColumns {
  experimentId: AnyPgColumn;
  unitId: AnyPgColumn;
  observationId: AnyPgColumn;
}

export function recordsIn(
  table: UnitDayColumns,
  experimentId: string,
  scope: RecordScope,
): SQL | undefined {
  return and(
    eq(table.experimentId, experimentId),
    unitsIn(experimentId, table.unitId, scope.units),
    scope.observation === undefined
      ? undefined
      : eq(table.observationId, scope.observation),
  );
}

export function unitRowsIn(
  experimentId: string,
  scope: UnitScope,
): SQL | undefined {
  return and(
    eq(experimentUnits.experimentId, experimentId),
    scope === "all"
      ? undefined
      : "units" in scope
        ? among(experimentUnits.id, scope.units)
        : eq(experimentUnits.treatmentId, scope.treatment),
  );
}

export function atUnitTreatment() {
  return and(
    eq(experimentTreatments.experimentId, experimentUnits.experimentId),
    eq(experimentTreatments.id, experimentUnits.treatmentId),
  );
}

/** Total order over units joined via `atUnitTreatment`; `id` breaks ties (e.g. `T1-1` vs `T1-01`) for stable pagination. */
export const UNIT_ORDER = [
  asc(experimentTreatments.position),
  sql`${experimentUnits.codeOrder} collate "C"`,
  asc(experimentUnits.id),
];

export interface UnitWindow {
  offset: number;
  limit: number;
}

export function scopeOfRead(
  scope: UnitScope,
  window: UnitWindow | undefined,
  units: readonly { id: string }[],
): UnitScope {
  return window ? { units: units.map((unit) => unit.id) } : scope;
}

function escapeLike(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "\\%")
    .replaceAll("_", "\\_");
}

function unitMatchesQuery(query: string | undefined): SQL | undefined {
  const trimmed = query?.trim();
  if (!trimmed) return undefined;
  const pattern = `%${escapeLike(trimmed)}%`;
  return or(
    sql`${experimentUnits.code} ilike ${pattern} escape '\\'`,
    sql`${experimentTreatments.name} ilike ${pattern} escape '\\'`,
  );
}

export async function listUnits(
  experimentId: string,
  db: Executor,
  scope: UnitScope = "all",
  window?: UnitWindow,
  query?: string,
): Promise<Unit[]> {
  const searchPredicate = unitMatchesQuery(query);
  const unitQuery = db
    .select({ unit: experimentUnits })
    .from(experimentUnits)
    .innerJoin(experimentTreatments, atUnitTreatment())
    .where(and(unitRowsIn(experimentId, scope), searchPredicate))
    .orderBy(...UNIT_ORDER)
    .$dynamic();
  const rows = (
    window
      ? await unitQuery.offset(window.offset).limit(window.limit)
      : await unitQuery
  ).map((row) => row.unit);
  if (rows.length === 0) return [];
  const eventRows = await db
    .select()
    .from(experimentCultureEvents)
    .where(
      recordsIn(experimentCultureEvents, experimentId, {
        units: searchPredicate
          ? { units: rows.map((row) => row.id) }
          : scopeOfRead(scope, window, rows),
      }),
    )
    .orderBy(
      asc(experimentCultureEvents.recordedAt),
      asc(experimentCultureEvents.id),
    );
  const byUnit = new Map<string, CultureEvent[]>();
  for (const row of eventRows) {
    const events = byUnit.get(row.unitId) ?? [];
    events.push(toCultureEvent(row));
    byUnit.set(row.unitId, events);
  }
  return rows.map((row) => toUnit(row, byUnit.get(row.id) ?? []));
}

export async function countUnits(
  experimentId: string,
  db: Executor,
  scope: UnitScope = "all",
  query?: string,
): Promise<number> {
  const searchPredicate = unitMatchesQuery(query);
  if (searchPredicate) {
    const [row] = await db
      .select({ units: count() })
      .from(experimentUnits)
      .innerJoin(experimentTreatments, atUnitTreatment())
      .where(and(unitRowsIn(experimentId, scope), searchPredicate));
    return row!.units;
  }
  const [row] = await db
    .select({ units: count() })
    .from(experimentUnits)
    .where(unitRowsIn(experimentId, scope));
  return row!.units;
}

export async function countUnitsByTreatment(
  experimentId: string,
  db: Executor,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ treatment: experimentUnits.treatmentId, units: count() })
    .from(experimentUnits)
    .where(eq(experimentUnits.experimentId, experimentId))
    .groupBy(experimentUnits.treatmentId);
  return new Map(rows.map((row) => [row.treatment, row.units]));
}

const EXCLUDING_CULTURE_EVENT_TYPES = CULTURE_EVENT_TYPES.filter(
  cultureEventExcludesFromAnalysis,
);

/** Whether a culture event excludes a unit's record on `observedOn` from analysis and review. */
export function unitExcludedOn(
  experimentId: AnyPgColumn | string,
  unitId: SQLWrapper,
  observedOn: AnyPgColumn | string,
  db: Executor,
) {
  const eventObs = alias(experimentObservations, "exclusion_observation");
  return exists(
    db
      .select({ id: experimentCultureEvents.id })
      .from(experimentCultureEvents)
      .innerJoin(
        eventObs,
        and(
          eq(eventObs.experimentId, experimentCultureEvents.experimentId),
          eq(eventObs.id, experimentCultureEvents.observationId),
        ),
      )
      .where(
        and(
          eq(experimentCultureEvents.experimentId, experimentId),
          eq(experimentCultureEvents.unitId, unitId),
          or(
            and(
              inArray(
                experimentCultureEvents.type,
                EXCLUDING_CULTURE_EVENT_TYPES,
              ),
              lte(eventObs.observedOn, observedOn),
            ),
            and(
              inArray(
                experimentCultureEvents.type,
                TERMINAL_CULTURE_EVENT_TYPES,
              ),
              lt(eventObs.observedOn, observedOn),
            ),
          ),
        ),
      ),
  );
}

/** Subquery returning each off-bench unit's terminal event date; mirrors domain `unitLeftOn`. */
export function benchExits(experimentId: string, db: Executor) {
  const observation = alias(experimentObservations, "exit_observation");
  return db
    .select({
      unit: sql<string>`${experimentCultureEvents.unitId}`.as("unit"),
      leftOn: sql<string>`${observation.observedOn}`.as("left_on"),
    })
    .from(experimentCultureEvents)
    .innerJoin(
      observation,
      and(
        eq(observation.experimentId, experimentCultureEvents.experimentId),
        eq(observation.id, experimentCultureEvents.observationId),
      ),
    )
    .where(
      and(
        eq(experimentCultureEvents.experimentId, experimentId),
        inArray(experimentCultureEvents.type, [
          ...TERMINAL_CULTURE_EVENT_TYPES,
        ]),
      ),
    )
    .as("bench_exit");
}

/** What a record keeps as its author: the name, which stays when the account is deleted. */
export async function authorName(
  user: string | undefined,
  db: Executor,
): Promise<string | null> {
  if (user === undefined) return null;
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, user));
  return row?.name ?? user;
}

/** How many counts a unit has had on a day, up to and including the one that stands. */
function standingNumber(db: Executor) {
  const revision = alias(experimentManualReadingRevisions, "earlier_revision");
  const standing = alias(experimentManualReadingRevisions, "standing_revision");
  return db
    .select({ number: count() })
    .from(revision)
    .innerJoin(standing, eq(standing.id, manualReadingHeads.revisionId))
    .where(
      and(
        eq(revision.experimentId, standing.experimentId),
        eq(revision.unitId, standing.unitId),
        eq(revision.observationId, standing.observationId),
        lte(revision.sequence, standing.sequence),
      ),
    );
}

/** The counts that stand; a withdrawn one is only in the history. */
export async function listManualReadings(
  experimentId: string,
  db: Executor,
  scope: RecordScope = { units: "all" },
): Promise<ManualReading[]> {
  const head = manualReadingHeads;
  const rows = await db
    .select({
      unit: head.unitId,
      observation: head.observationId,
      tally: head.tally,
      revisionId: head.revisionId,
      number: sql<number>`(${standingNumber(db)})`.mapWith(Number),
      recordedAt: head.recordedAt,
      recordedBy: head.recordedBy,
    })
    .from(head)
    .where(recordsIn(head, experimentId, scope))
    .orderBy(asc(head.observationId), asc(head.unitId));
  return rows.map((row) =>
    manualReadingSchema.parse({
      ...row,
      recordedAt: row.recordedAt.toISOString(),
    }),
  );
}

export async function listObservations(
  experimentId: string,
  db: Executor,
): Promise<ExperimentObservation[]> {
  const observation = alias(experimentObservations, "observation");
  const recordedOn = (table: UnitDayTable) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(table)
        .where(
          and(
            eq(table.experimentId, observation.experimentId),
            eq(table.observationId, observation.id),
          ),
        ),
    );
  const unitsTaking = (baseline: SQL) =>
    exists(
      db
        .select({ one: sql`1` })
        .from(experimentUnits)
        .where(and(eq(experimentUnits.experimentId, experimentId), baseline)),
    );
  const rows = await db
    .select({
      id: observation.id,
      observedOn: observation.observedOn,
      note: observation.note,
      named: sql<boolean>`${unitsTaking(eq(experimentUnits.baselineObservationId, observation.id))}`,
      firstTaken: sql<boolean>`${unitsTaking(isNull(experimentUnits.baselineObservationId))}`,
      hasRecords: sql<boolean>`${recordedOn(experimentObservationImages)} or ${recordedOn(experimentManualReadings)} or ${recordedOn(experimentCultureEvents)}`,
    })
    .from(observation)
    .where(eq(observation.experimentId, experimentId))
    .orderBy(asc(observation.observedOn));
  return rows.map(({ named, firstTaken, ...day }, index) =>
    experimentObservationSchema.parse({
      ...day,
      ordinal: index + 1,
      baselineDay: named || (index === 0 && firstTaken),
    }),
  );
}

export function requireObservation(
  observations: readonly ExperimentObservation[],
  observationId: string,
): ExperimentObservation {
  const observation = observations.find((item) => item.id === observationId);
  if (!observation) {
    throw new ObservationNotFoundError(`Unknown observation: ${observationId}`);
  }
  return observation;
}

export function atObservationImage(
  experimentId: string,
  observationImageId: string,
) {
  return and(
    eq(experimentObservationImages.experimentId, experimentId),
    eq(experimentObservationImages.id, observationImageId),
  );
}

export async function hasRecords(
  experimentId: string,
  scope: RecordScope,
  db: Executor,
  tables: readonly UnitDayTable[] = [
    experimentObservationImages,
    experimentManualReadings,
    experimentCultureEvents,
  ],
): Promise<boolean> {
  for (const table of tables) {
    const [found] = await db
      .select({ one: sql`1` })
      .from(table)
      .where(recordsIn(table, experimentId, scope))
      .limit(1);
    if (found) return true;
  }
  return false;
}

export async function requireTreatment(
  experimentId: string,
  treatmentId: string,
  db: Executor,
): Promise<Treatment> {
  const [treatment] = await db
    .select()
    .from(experimentTreatments)
    .where(atTreatment(experimentId, treatmentId));
  if (!treatment) {
    throw new TreatmentNotFoundError(`Unknown treatment: ${treatmentId}`);
  }
  return toTreatment(treatment);
}

export async function requireUnit(
  experimentId: string,
  unitId: string,
  db: Executor,
): Promise<Unit> {
  const [unit] = await listUnits(experimentId, db, { units: [unitId] });
  if (!unit) throw new UnitNotFoundError(`Unknown unit: ${unitId}`);
  return unit;
}

export async function requireUnits(
  experimentId: string,
  unitIds: readonly string[],
  db: Executor,
): Promise<Unit[]> {
  const units = await listUnits(experimentId, db, { units: unitIds });
  const found = new Set(units.map((unit) => unit.id));
  const unknown = unitIds.filter((id) => !found.has(id));
  if (unknown.length > 0) {
    throw new UnitNotFoundError(`Unknown units: ${unknown.join(", ")}`);
  }
  return units;
}

export async function selectedUnits(
  experimentId: string,
  selection: UnitSelection,
  db: Executor,
): Promise<{ units: Unit[]; scope: UnitScope }> {
  if (Array.isArray(selection)) {
    const units = await requireUnits(experimentId, selection, db);
    return { units, scope: { units: selection } };
  }
  const { treatment, expected } = selection;
  if (treatment !== null) await requireTreatment(experimentId, treatment, db);
  const scope: UnitScope = treatment === null ? "all" : { treatment };
  const units = await listUnits(experimentId, db, scope);
  if (units.length !== expected) {
    throw new UnitSelectionConflictError(
      `The selection was made over ${expected} units and now covers ${units.length}`,
    );
  }
  return { units, scope };
}

export function atImageUnit() {
  return and(
    eq(experimentUnits.experimentId, experimentObservationImages.experimentId),
    eq(experimentUnits.id, experimentObservationImages.unitId),
  );
}

export function atImageObservation() {
  return and(
    eq(
      experimentObservations.experimentId,
      experimentObservationImages.experimentId,
    ),
    eq(experimentObservations.id, experimentObservationImages.observationId),
  );
}
