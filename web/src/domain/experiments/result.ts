import { z } from "zod";

import { classCount, sameClasses } from "../models/classes";
import type { LegacyDayClasses } from "./analysis";
import { rateKind, rateKindSchema } from "./measurement";
import {
  cellReadingSchema,
  type DesignObservation,
  type ExperimentRecords,
  type ExperimentSummary,
  exclusionSchema,
  type ResultDesign,
  type SheetCell,
  type SheetRow,
  type Statistic,
  statisticSchema,
  type TreatmentDaySummary,
  type UnitRowOverview,
} from "./read-model";
import type { ResultRelease } from "./releases";
import {
  calendarDaySchema,
  daysAfter,
  observationIdSchema,
  type Treatment,
  treatmentIdSchema,
  unitIdSchema,
} from "./schema";
import { sheetRows } from "./sheet";
import { resultSummary } from "./summary";

/**
 * What an experiment comes to: its design, each unit on each day, and the statistics. Pages, exports,
 * releases and comparisons all read this and nothing beside it, whether it was worked out just now,
 * kept in a release, or worked out for a version nobody uses yet.
 */
export interface ExperimentResult {
  design: ResultDesign;
  rows: SheetRow[];
  summary: ExperimentSummary;
}

/** `legacyDayClasses` is only for keeping results from before an experiment had one measurement. */
export function experimentResult(
  records: ExperimentRecords,
  legacyDayClasses?: LegacyDayClasses,
): ExperimentResult {
  const { experiment, model, effectiveVersionId, treatments } = records;
  const design: ResultDesign = {
    experiment,
    model: { id: model.id, name: model.name, classes: model.classes },
    effectiveVersionId,
    treatments,
    observations: records.observations.map((day) => {
      const classes = legacyDayClasses?.get(day.id);
      return classes ? { ...day, numeratorClasses: [...classes] } : day;
    }),
  };
  const rows = sheetRows(records, legacyDayClasses);
  return { design, rows, summary: resultSummary(design, rows) };
}

/** One unit's own row. `result` may hold that unit alone. Null when it does not hold it. */
export function unitRow(
  { design, rows }: ExperimentResult,
  unitId: string,
): UnitRowOverview | null {
  const row = rows.find(({ unit }) => unit.id === unitId);
  const treatment = design.treatments.find(
    ({ id }) => id === row?.unit.treatment,
  );
  return row && treatment
    ? {
        experiment: design.experiment,
        treatment,
        observations: design.observations,
        rateKind: rateKind(design.experiment.measurement),
        ...row,
      }
    : null;
}

/** What a page showed a number under. Two readings with equal fingerprints are the same result. */
export interface ResultContext {
  /** Null for the experiment as it reads now. */
  release: ResultRelease | null;
  fingerprint: string;
}

/** A result without its units. */
export interface ResultOverview extends ResultContext {
  design: ResultDesign;
  summary: ExperimentSummary;
}

export type ResultValue = string | number | boolean | null;

/** One unit on one day: a row of the exported table. */
interface ResultLine {
  design: ResultDesign;
  treatment: Treatment;
  unit: SheetRow["unit"];
  day: DesignObservation;
  cell: SheetCell;
}

const conditionScopeSchema = z.enum([
  "experiment",
  "treatment",
  "unit",
  "observation",
]);

export interface Change<T> {
  before: T;
  after: T;
}

/** What a condition was set for. */
export type ConditionScope = z.infer<typeof conditionScopeSchema>;

// What a number was read from. A change here alone leaves every number as it was.
const EVIDENCE_KINDS = [
  "photograph",
  "annotation",
  "manual",
  "detection",
  "dish",
] as const;

const cellChangeKindSchema = z.enum([
  "count",
  "classes",
  "denominator",
  "rate",
  "source",
  "exclusion",
  "unclear",
  "events",
  ...EVIDENCE_KINDS,
]);

export type CellChangeKind = z.infer<typeof cellChangeKindSchema>;

function isEvidence(kind: CellChangeKind): boolean {
  return (EVIDENCE_KINDS as readonly string[]).includes(kind);
}

interface ResultColumn {
  /** Part of the file format, so scripts written against one export read the next. */
  name: string;
  value: (line: ResultLine) => ResultValue;
  /**
   * What a difference in the column means: a condition set for its scope, or a change to the cell.
   * `key` names the row. `derived` restates other columns, so their differences already say it.
   */
  says: ConditionScope | CellChangeKind | "key" | "derived";
  /** What a person reads for a value that is an identifier. */
  shown?: (line: ResultLine) => ResultValue;
}

interface UnitSubject {
  unit: SheetRow["unit"];
  treatment: Treatment;
}

const experimentColumn = <Name extends string>(
  name: Name,
  read: (design: ResultDesign) => ResultValue,
) => ({
  name,
  says: "experiment" as const,
  read,
  value: ({ design }: ResultLine) => read(design),
});

const treatmentColumn = <Name extends string>(
  name: Name,
  read: (treatment: Treatment) => ResultValue,
) => ({
  name,
  says: "treatment" as const,
  read,
  value: ({ treatment }: ResultLine) => read(treatment),
});

const unitColumn = <Name extends string>(
  name: Name,
  read: (subject: UnitSubject) => ResultValue,
  shownRead?: (subject: UnitSubject) => ResultValue,
) => ({
  name,
  says: "unit" as const,
  read,
  ...(shownRead && { shownRead }),
  value: ({ unit, treatment }: ResultLine) => read({ unit, treatment }),
  ...(shownRead && {
    shown: ({ unit, treatment }: ResultLine) => shownRead({ unit, treatment }),
  }),
});

const observationColumn = <Name extends string>(
  name: Name,
  read: (day: DesignObservation) => ResultValue,
) => ({
  name,
  says: "observation" as const,
  read,
  value: ({ day }: ResultLine) => read(day),
});

const experimentOf = ({ design }: ResultLine) => design.experiment;
const measurementOf = ({ design }: ResultLine) => design.experiment.measurement;

/** The detection in play: a confirmed annotation leaves none. */
const detectionOf = ({ cell: { image } }: ResultLine) =>
  image?.detectionTally && !image.annotationTally ? image : null;

const baselineDate = ({ design, cell }: ResultLine) =>
  design.observations.find((day) => day.id === cell.denominator?.observation)
    ?.observedOn ?? null;

/**
 * Everything a result says, one column each. Both the exported table and every comparison are made
 * from this list, so two results are the same exactly when their tables are.
 */
const RESULT_COLUMNS = [
  {
    name: "experiment_id",
    value: (line) => experimentOf(line).id,
    says: "key",
  },
  experimentColumn("experiment_name", ({ experiment }) => experiment.name),
  experimentColumn(
    "plant_material",
    ({ experiment }) => experiment.plantMaterial,
  ),
  experimentColumn("explant_type", ({ experiment }) => experiment.explantType),
  experimentColumn("base_medium", ({ experiment }) => experiment.baseMedium),
  experimentColumn("experiment_note", ({ experiment }) => experiment.notes),
  experimentColumn(
    "inoculated_on",
    ({ experiment }) => experiment.inoculatedOn,
  ),
  experimentColumn("model_id", ({ model }) => model.id),
  experimentColumn(
    "effective_version_id",
    ({ effectiveVersionId }) => effectiveVersionId,
  ),
  experimentColumn(
    "baseline_mode",
    ({ experiment }) => experiment.measurement.baselineMode,
  ),
  {
    name: "rate_kind",
    value: (line) => rateKind(measurementOf(line)),
    says: "derived",
  },
  experimentColumn("denominator_classes", ({ experiment: { measurement } }) =>
    measurement.baselineMode === "fixed_count"
      ? null
      : measurement.denominatorClasses.join(";"),
  ),
  experimentColumn(
    "default_initial_count",
    ({ experiment: { measurement } }) =>
      measurement.baselineMode === "fixed_count"
        ? measurement.defaultInitialCount
        : null,
  ),
  experimentColumn(
    "counts_unclear",
    ({ experiment }) => experiment.countsUnclear,
  ),
  unitColumn(
    "treatment_id",
    ({ treatment }) => treatment.id,
    ({ treatment }) => treatment.name,
  ),
  treatmentColumn("treatment", (treatment) => treatment.name),
  treatmentColumn("factor_name", (treatment) => treatment.factor?.name ?? null),
  treatmentColumn(
    "factor_level",
    (treatment) => treatment.factor?.level ?? null,
  ),
  treatmentColumn("factor_unit", (treatment) => treatment.factor?.unit ?? null),
  treatmentColumn("treatment_note", (treatment) => treatment.note),
  { name: "unit_id", value: ({ unit }) => unit.id, says: "key" },
  unitColumn("unit_code", ({ unit }) => unit.code),
  { name: "observation_id", value: ({ day }) => day.id, says: "key" },
  observationColumn("observation_date", (day) => day.observedOn),
  observationColumn("observation_note", (day) => day.note),
  {
    name: "days_after_inoculation",
    value: (line) =>
      daysAfter(experimentOf(line).inoculatedOn, line.day.observedOn),
    says: "derived",
  },
  observationColumn("numerator_classes", (day) =>
    day.numeratorClasses.join(";"),
  ),
  {
    name: "numerator_count",
    value: ({ cell }) => cell.reading?.count ?? null,
    says: "count",
  },
  {
    name: "denominator_count",
    value: ({ cell }) => cell.denominator?.count ?? null,
    says: "denominator",
  },
  // Kept as it was worked out, so that a rate which no longer follows from its counts still shows.
  { name: "rate", value: ({ cell }) => cell.rate, says: "rate" },
  {
    name: "reading_source",
    value: ({ cell }) => cell.reading?.source ?? null,
    says: "source",
  },
  {
    name: "denominator_source",
    value: ({ cell }) => cell.denominator?.source ?? null,
    says: "denominator",
  },
  {
    name: "baseline_observation_id",
    value: ({ cell }) => cell.denominator?.observation ?? null,
    says: "denominator",
  },
  { name: "baseline_date", value: baselineDate, says: "derived" },
  {
    name: "excluded",
    value: ({ cell }) => cell.exclusion !== null,
    says: "derived",
  },
  {
    name: "exclusion_reason",
    value: ({ cell: { exclusion } }) =>
      exclusion?.reason === "event"
        ? exclusion.event.type
        : (exclusion?.reason ?? null),
    says: "exclusion",
  },
  {
    name: "unclear",
    value: ({ cell }) => cell.image?.unclear ?? false,
    says: "unclear",
  },
  {
    name: "culture_events",
    value: ({ unit, day }) =>
      unit.events
        .filter((event) => event.observation === day.id)
        .map(({ type }) => type)
        .sort()
        .join(";") || null,
    says: "events",
  },
  {
    name: "image_digest",
    value: ({ cell }) => cell.image?.digest ?? null,
    says: "photograph",
  },
  {
    name: "annotation_revision_id",
    value: ({ cell }) => cell.image?.annotationRevisionId ?? null,
    says: "annotation",
  },
  {
    name: "manual_revision_id",
    value: ({ cell }) => cell.manual?.revisionId ?? null,
    says: "manual",
  },
  {
    name: "detection_version_id",
    value: (line) => detectionOf(line)?.detectionVersionId ?? null,
    says: "detection",
  },
  {
    name: "framing_digest",
    value: (line) => detectionOf(line)?.framingDigest ?? null,
    says: "detection",
  },
  {
    name: "dish_x",
    value: ({ cell }) => cell.image?.dish?.x ?? null,
    says: "dish",
  },
  {
    name: "dish_y",
    value: ({ cell }) => cell.image?.dish?.y ?? null,
    says: "dish",
  },
  {
    name: "dish_radius",
    value: ({ cell }) => cell.image?.dish?.radius ?? null,
    says: "dish",
  },
] as const satisfies readonly ResultColumn[];

/** The columns that hold a condition, by the names they are exported under. */
type ConditionColumnName = Extract<
  (typeof RESULT_COLUMNS)[number],
  { says: ConditionScope }
>["name"];

/** Which `class_` columns the table has, and in what order. No row says so, least of all an empty one. */
const CLASS_COLUMNS = "model_classes";

export type ConditionField = ConditionColumnName | typeof CLASS_COLUMNS;

const EXPERIMENT_COLUMNS = RESULT_COLUMNS.filter(
  (
    column,
  ): column is Extract<
    (typeof RESULT_COLUMNS)[number],
    { says: "experiment" }
  > => column.says === "experiment",
);
const TREATMENT_COLUMNS = RESULT_COLUMNS.filter(
  (
    column,
  ): column is Extract<
    (typeof RESULT_COLUMNS)[number],
    { says: "treatment" }
  > => column.says === "treatment",
);
const UNIT_COLUMNS = RESULT_COLUMNS.filter(
  (
    column,
  ): column is Extract<(typeof RESULT_COLUMNS)[number], { says: "unit" }> =>
    column.says === "unit",
);
const OBSERVATION_COLUMNS = RESULT_COLUMNS.filter(
  (
    column,
  ): column is Extract<
    (typeof RESULT_COLUMNS)[number],
    { says: "observation" }
  > => column.says === "observation",
);

const CONDITION_COLUMNS = [
  ...EXPERIMENT_COLUMNS,
  ...TREATMENT_COLUMNS,
  ...UNIT_COLUMNS,
  ...OBSERVATION_COLUMNS,
];

/** A class nobody looked for is missing, which is not the same as zero. */
function classReading(
  { reading, manual, image }: SheetCell,
  name: string,
): number | null {
  if (manual && reading?.source === "manual")
    return Object.hasOwn(manual.tally, name) ? manual.tally[name]! : null;
  if (image?.annotationTally) return classCount(image.annotationTally, name);
  return image?.detectionTally && image.detectionClasses.includes(name)
    ? classCount(image.detectionTally, name)
    : null;
}

function resultColumns(classes: readonly string[]): ResultColumn[] {
  return [
    ...RESULT_COLUMNS,
    ...classes.map((name): ResultColumn => ({
      name: `class_${name}`,
      value: ({ design, cell }) =>
        design.model.classes.includes(name) ? classReading(cell, name) : null,
      says: "classes",
    })),
  ];
}

function resultLines({ design, rows }: ExperimentResult): ResultLine[] {
  const treatments = new Map(design.treatments.map((item) => [item.id, item]));
  const days = new Map(design.observations.map((day) => [day.id, day]));
  return rows.flatMap(({ unit, cells }) =>
    cells.map((cell) => ({
      design,
      treatment: treatments.get(unit.treatment)!,
      unit,
      day: days.get(cell.observation)!,
      cell,
    })),
  );
}

export interface ResultTable {
  columns: string[];
  rows: ResultValue[][];
}

/**
 * One row per unit and observation. A rate is always the row's own numerator_count over its
 * denominator_count, and rate_kind says what it means. An excluded row keeps its counts beside the
 * exclusion.
 */
export function resultTable(result: ExperimentResult): ResultTable {
  const columns = resultColumns(result.design.model.classes);
  return {
    columns: columns.map(({ name }) => name),
    rows: resultLines(result).map((line) =>
      columns.map(({ value }) => value(line)),
    ),
  };
}

const resultValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

const changeOf = <T extends z.ZodType>(value: T) =>
  z.strictObject({ before: value, after: value });

const unitNameSchema = z.strictObject({ id: unitIdSchema, code: z.string() });
const dayNameSchema = z.strictObject({
  id: observationIdSchema,
  observedOn: calendarDaySchema,
});
const treatmentNameSchema = z.strictObject({
  id: treatmentIdSchema,
  name: z.string(),
});

const cellStateSchema = z.strictObject({
  count: z.int().min(0).nullable(),
  denominator: z.int().min(0).nullable(),
  rate: z.number().nullable(),
  source: cellReadingSchema.shape.source.nullable(),
  exclusion: exclusionSchema.nullable(),
});

/** What a unit read on a day, as far as a statistic depends on it. */
export type CellState = z.infer<typeof cellStateSchema>;

const cellChangeSchema = z.strictObject({
  unit: unitNameSchema,
  observation: dayNameSchema,
  kinds: z.array(cellChangeKindSchema).min(1),
  // Empty on a side that has no such unit or day.
  before: cellStateSchema,
  after: cellStateSchema,
});

export type CellChange = z.infer<typeof cellChangeSchema>;

const treatmentDayStatisticsSchema = z.strictObject({
  count: statisticSchema.nullable(),
  rate: statisticSchema.nullable(),
});

export const resultDiffSchema = z.strictObject({
  // What the rates on each side mean, whether or not that changed.
  rateKind: changeOf(rateKindSchema),
  // How the experiment was set up, whether or not any number followed. A change made alike to several
  // treatments, units or days is given once. `field` is the exported column, or `model_classes` for
  // the classes that have columns of their own.
  conditions: z.array(
    z.strictObject({
      scope: conditionScopeSchema,
      field: z.enum([
        ...CONDITION_COLUMNS.map(({ name }) => name),
        CLASS_COLUMNS,
      ]),
      // Empty for the experiment itself.
      subjects: z.array(z.strictObject({ id: z.string(), label: z.string() })),
      ...changeOf(resultValueSchema).shape,
    }),
  ),
  // Treatments, units and days that only one side has.
  subjects: z.array(
    z.strictObject({
      scope: conditionScopeSchema.exclude(["experiment"]),
      change: z.enum(["added", "removed"]),
      id: z.string(),
      label: z.string(),
    }),
  ),
  statistics: z.array(
    z.strictObject({
      treatment: treatmentNameSchema,
      observation: dayNameSchema,
      ...changeOf(treatmentDayStatisticsSchema).shape,
    }),
  ),
  // Cells whose count, denominator, rate, exclusion or events changed.
  cells: z.array(cellChangeSchema),
  // Cells whose numbers stand, read from something else than before.
  evidence: z.array(cellChangeSchema),
});

/** How one result differs from another. */
export type ResultDiff = z.infer<typeof resultDiffSchema>;
export type ConditionChange = ResultDiff["conditions"][number];
export type SubjectChange = ResultDiff["subjects"][number];
export type StatisticsChange = ResultDiff["statistics"][number];

/** True exactly when both results export the same table. */
export function isSameResult(diff: ResultDiff): boolean {
  return (
    diff.conditions.length === 0 &&
    diff.subjects.length === 0 &&
    diff.statistics.length === 0 &&
    diff.cells.length === 0 &&
    diff.evidence.length === 0
  );
}

const NOTHING: CellState = {
  count: null,
  denominator: null,
  rate: null,
  source: null,
  exclusion: null,
};

function cellState(line: ResultLine | undefined): CellState {
  return line
    ? {
        count: line.cell.reading?.count ?? null,
        denominator: line.cell.denominator?.count ?? null,
        rate: line.cell.rate,
        source: line.cell.reading?.source ?? null,
        exclusion: line.cell.exclusion,
      }
    : NOTHING;
}

/** Both sides' entries, in the later one's order, then what only the earlier one had. */
function union<T>(
  before: readonly T[],
  after: readonly T[],
  key: (item: T) => string,
): T[] {
  const kept = new Set(after.map(key));
  return [...after, ...before.filter((item) => !kept.has(key(item)))];
}

const idOf = ({ id }: { id: string }) => id;

type SubjectScope = SubjectChange["scope"];

interface SubjectMap {
  treatment: Map<string, Treatment>;
  observation: Map<string, DesignObservation>;
  unit: Map<string, UnitSubject>;
}

type SubjectOf<S extends SubjectScope> =
  SubjectMap[S] extends Map<string, infer V> ? V : never;

const SUBJECT_SCOPES = [
  "treatment",
  "observation",
  "unit",
] as const satisfies readonly SubjectScope[];

const SUBJECT_LABEL: {
  [S in SubjectScope]: (subject: SubjectOf<S>) => {
    id: string;
    label: string;
  };
} = {
  treatment: (treatment) => ({ id: treatment.id, label: treatment.name }),
  observation: (day) => ({ id: day.id, label: day.observedOn }),
  unit: ({ unit }) => ({ id: unit.id, label: unit.code }),
};

/** Subjects present on a side, derived from design and rows even when there are no observations. */
function subjectsOf({ design, rows }: ExperimentResult): SubjectMap {
  const treatmentsById = new Map(
    design.treatments.map((item) => [item.id, item]),
  );
  const treatment = new Map<string, Treatment>();
  const unit = new Map<string, UnitSubject>();
  for (const row of rows) {
    const group = treatmentsById.get(row.unit.treatment);
    if (!group) continue;
    if (!treatment.has(group.id)) treatment.set(group.id, group);
    if (!unit.has(row.unit.id))
      unit.set(row.unit.id, { unit: row.unit, treatment: group });
  }
  const observation = new Map(design.observations.map((day) => [day.id, day]));
  return { treatment, observation, unit };
}

function subjectChanges(
  before: ExperimentResult,
  after: ExperimentResult,
  wasAll: SubjectMap,
  isAll: SubjectMap,
): SubjectChange[] {
  // A treatment that lost its last unit is still a treatment.
  const stands = (scope: SubjectScope, id: string, design: ResultDesign) =>
    scope === "treatment" && design.treatments.some((item) => item.id === id);

  const scopeChanges = <S extends SubjectScope>(scope: S): SubjectChange[] => {
    const was = wasAll[scope];
    const is = isAll[scope];
    const labelOf = SUBJECT_LABEL[scope];
    return [
      ...[...is].flatMap(([id, subject]) =>
        was.has(id) || stands(scope, id, before.design)
          ? []
          : [
              {
                scope,
                change: "added" as const,
                ...labelOf(subject as SubjectOf<S>),
              },
            ],
      ),
      ...[...was].flatMap(([id, subject]) =>
        is.has(id) || stands(scope, id, after.design)
          ? []
          : [
              {
                scope,
                change: "removed" as const,
                ...labelOf(subject as SubjectOf<S>),
              },
            ],
      ),
    ];
  };

  return SUBJECT_SCOPES.flatMap((scope) => scopeChanges(scope));
}

/** A class more or less, or another order, makes another table even where nobody counted the class. */
function classColumnsChange({
  before,
  after,
}: Change<ResultDesign>): ConditionChange[] {
  return sameClasses(before.model.classes, after.model.classes)
    ? []
    : [
        {
          scope: "experiment",
          field: CLASS_COLUMNS,
          subjects: [],
          before: before.model.classes.join(";"),
          after: after.model.classes.join(";"),
        },
      ];
}

function conditionChanges(
  before: ExperimentResult,
  after: ExperimentResult,
  wasAll: SubjectMap,
  isAll: SubjectMap,
): ConditionChange[] {
  const changes = new Map<string, ConditionChange>();
  const compare = <Subject>(
    scope: ConditionScope,
    columns: readonly {
      name: ConditionColumnName;
      read: (subject: Subject) => ResultValue;
      shownRead?: (subject: Subject) => ResultValue;
    }[],
    from: Subject,
    to: Subject,
    subject: ConditionChange["subjects"][number] | null,
  ) => {
    for (const { name, read, shownRead = read } of columns) {
      const was = read(from);
      const is = read(to);
      if (was === is) continue;
      const key = JSON.stringify([scope, name, was, is]);
      const alike = changes.get(key) ?? {
        scope,
        field: name,
        subjects: [],
        before: shownRead(from),
        after: shownRead(to),
      };
      if (subject) alike.subjects.push(subject);
      changes.set(key, alike);
    }
  };
  compare("experiment", EXPERIMENT_COLUMNS, before.design, after.design, null);
  const compareScope = <S extends SubjectScope>(
    scope: S,
    columns: readonly {
      name: ConditionColumnName;
      read: (subject: SubjectOf<S>) => ResultValue;
      shownRead?: (subject: SubjectOf<S>) => ResultValue;
    }[],
  ) => {
    const was = wasAll[scope];
    const labelOf = SUBJECT_LABEL[scope];
    for (const [id, current] of isAll[scope]) {
      const earlier = was.get(id);
      if (earlier)
        compare(
          scope,
          columns,
          earlier as SubjectOf<S>,
          current as SubjectOf<S>,
          labelOf(current as SubjectOf<S>),
        );
    }
  };
  compareScope("treatment", TREATMENT_COLUMNS);
  compareScope("observation", OBSERVATION_COLUMNS);
  compareScope("unit", UNIT_COLUMNS);
  return [...changes.values()];
}

/** Whether anything was recorded for a unit on a day. */
function hasContent({ unit, day, cell }: ResultLine): boolean {
  return (
    cell.image !== null ||
    cell.manual !== null ||
    unit.events.some((event) => event.observation === day.id)
  );
}

interface CellColumn extends ResultColumn {
  says: CellChangeKind;
}

const isCellColumn = (column: ResultColumn): column is CellColumn =>
  (cellChangeKindSchema.options as readonly string[]).includes(column.says);

function cellChange(
  before: ResultLine | undefined,
  after: ResultLine | undefined,
  columns: readonly CellColumn[],
): CellChange | null {
  const line = after ?? before;
  if (!line) return null;
  // A unit or day only one side has is listed as such; its cells add something only when recorded.
  if (!(before && after) && !hasContent(line)) return null;
  const kinds = new Set<CellChangeKind>();
  // Against no cell at all, a flag nobody set is no difference.
  const read = (side: ResultLine | undefined, { value }: CellColumn) =>
    (side && value(side)) || null;
  for (const column of columns) {
    const same =
      before && after
        ? column.value(before) === column.value(after)
        : read(before, column) === read(after, column);
    if (!same) kinds.add(column.says);
  }
  return kinds.size
    ? {
        unit: { id: line.unit.id, code: line.unit.code },
        observation: { id: line.day.id, observedOn: line.day.observedOn },
        kinds: [...kinds],
        before: cellState(before),
        after: cellState(after),
      }
    : null;
}

// The order units are summed in can shift the last bits of a mean.
const close = (a: number | null, b: number | null) =>
  a === null || b === null
    ? a === b
    : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

function sameStatistic(a: Statistic | null, b: Statistic | null): boolean {
  return a === null || b === null
    ? a === b
    : a.n === b.n && close(a.mean, b.mean) && close(a.sd, b.sd);
}

const byDate = (a: DesignObservation, b: DesignObservation) =>
  a.observedOn.localeCompare(b.observedOn);

function statisticsChanges(
  before: ExperimentResult,
  after: ExperimentResult,
): StatisticsChange[] {
  const cellsOf = ({ summary }: ExperimentResult) =>
    new Map(
      summary.cells.map((cell) => [
        `${cell.treatment}:${cell.observation}`,
        cell,
      ]),
    );
  const statistics = (cell: TreatmentDaySummary | undefined) => ({
    count: cell?.count ?? null,
    rate: cell?.rate ?? null,
  });
  const was = cellsOf(before);
  const is = cellsOf(after);
  const days = union(
    before.design.observations,
    after.design.observations,
    idOf,
  ).sort(byDate);
  return union(before.design.treatments, after.design.treatments, idOf).flatMap(
    ({ id, name }) =>
      days.flatMap((day) => {
        const from = statistics(was.get(`${id}:${day.id}`));
        const to = statistics(is.get(`${id}:${day.id}`));
        return sameStatistic(from.count, to.count) &&
          sameStatistic(from.rate, to.rate)
          ? []
          : [
              {
                treatment: { id, name },
                observation: { id: day.id, observedOn: day.observedOn },
                before: from,
                after: to,
              },
            ];
      }),
  );
}

const lineKey = ({ unit, day }: ResultLine) => `${unit.id}:${day.id}`;

/** How `after` differs from `before`, two results of one experiment. */
export function diffResults(
  before: ExperimentResult,
  after: ExperimentResult,
): ResultDiff {
  const columns = resultColumns(
    union(
      before.design.model.classes,
      after.design.model.classes,
      (name) => name,
    ),
  );
  const cellColumns = columns.filter(isCellColumn);
  const beforeLines = resultLines(before);
  const afterLines = resultLines(after);
  const was = new Map(beforeLines.map((line) => [lineKey(line), line]));
  const is = new Map(afterLines.map((line) => [lineKey(line), line]));
  const designs = { before: before.design, after: after.design };
  const wasSubjects = subjectsOf(before);
  const isSubjects = subjectsOf(after);
  const changed = union(beforeLines, afterLines, lineKey).flatMap((line) => {
    const key = lineKey(line);
    return cellChange(was.get(key), is.get(key), cellColumns) ?? [];
  });
  return {
    rateKind: {
      before: rateKind(before.design.experiment.measurement),
      after: rateKind(after.design.experiment.measurement),
    },
    conditions: [
      ...classColumnsChange(designs),
      ...conditionChanges(before, after, wasSubjects, isSubjects),
    ],
    subjects: subjectChanges(before, after, wasSubjects, isSubjects),
    statistics: statisticsChanges(before, after),
    cells: changed.filter(({ kinds }) => !kinds.every(isEvidence)),
    evidence: changed.filter(({ kinds }) => kinds.every(isEvidence)),
  };
}
