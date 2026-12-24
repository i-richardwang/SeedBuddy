import { type ReactNode, useState } from "react";

import type { BaselineMode } from "../../domain/experiments/measurement";
import type { Statistic } from "../../domain/experiments/read-model";
import {
  type CellChange,
  type CellChangeKind,
  type CellState,
  type Change,
  type ConditionChange,
  type ConditionField,
  isSameResult,
  type ResultDiff,
  type ResultValue,
  type SubjectChange,
} from "../../domain/experiments/result";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { identifierLabel } from "../../domain/identifiers/schema";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { formatDay } from "../../ui/Day";
import { Button } from "../../ui/kit/Button";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Empty, EmptyPlace } from "../../ui/kit/Empty";
import { SectionHeader } from "../../ui/kit/SectionHeader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Tag } from "../../ui/kit/Tag";
import { Text } from "../../ui/kit/Text";
import { formatList } from "../../ui/lists";
import { countedClassesLabel } from "../../ui/model-names";
import { formatCount, formatRate } from "../../ui/numbers";
import {
  baselineModeLabel,
  exclusionLabel,
  formatStatistic,
  rateLabel,
  readingSourceLabel,
} from "./labels";

// Another model version can change every reading; the first ones are enough to see what happened.
const CELLS_PER_STEP = 50;

const fromTo = ({ before, after }: Change<string>) =>
  m.change_from_to({ before, after });

/**
 * What differs between two results of one experiment: how it was set up, its statistics, its readings,
 * and last what was only read again, since no number follows from that.
 */
export function ResultDiffView({
  diff,
  modelId,
}: {
  diff: ResultDiff;
  modelId: string;
}) {
  if (isSameResult(diff))
    return (
      <EmptyPlace variant="outlined">
        <Empty
          title={m.release_same()}
          description={m.release_same_description()}
        />
      </EmptyPlace>
    );
  const { conditions, subjects, statistics, cells, evidence, rateKind } = diff;
  const kinds = {
    before: rateLabel(rateKind.before),
    after: rateLabel(rateKind.after),
  };
  const rateHeading =
    kinds.before === kinds.after ? kinds.after : fromTo(kinds);
  return (
    <div className="flex flex-col gap-6">
      {conditions.length + subjects.length > 0 ? (
        <section className="flex flex-col gap-3">
          <SectionHeader size="compact" title={m.result_changed_conditions()} />
          <Descriptions>
            {conditions.map((change) => (
              <DescriptionsItem
                key={`${change.field}:${change.before}:${change.after}`}
                label={CONDITIONS[change.field].label()}
              >
                <ConditionValue change={change} modelId={modelId} />
              </DescriptionsItem>
            ))}
            {(["added", "removed"] as const).map((change) => (
              <SubjectsItem
                key={change}
                change={change}
                subjects={subjects.filter((item) => item.change === change)}
              />
            ))}
          </Descriptions>
        </section>
      ) : null}

      {statistics.length > 0 ? (
        <section className="flex flex-col gap-3">
          <SectionHeader
            size="compact"
            title={m.result_changed_statistics({
              count: statistics.length,
            })}
          />
          <Table
            aria-label={m.result_changed_statistics({
              count: statistics.length,
            })}
            size="small"
          >
            <TableHeader>
              <tr>
                <TableHead fixed="start">{m.treatment_label()}</TableHead>
                <TableHead>{m.observation_label()}</TableHead>
                <TableHead numeric>{m.summary_measure_count()}</TableHead>
                <TableHead numeric>{rateHeading}</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {statistics.map(({ treatment, observation, before, after }) => (
                <TableRow key={`${treatment.id}:${observation.id}`}>
                  <TableCell fixed="start" cellSlot="title">
                    {treatment.name}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDay(observation.observedOn)}
                  </TableCell>
                  {(["count", "rate"] as const).map((measure) => (
                    <TableCell key={measure} numeric>
                      <StatisticChange
                        before={before[measure]}
                        after={after[measure]}
                        measure={measure}
                      />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      ) : null}

      <CellChanges
        title={m.result_changed_cells({ count: cells.length })}
        cells={cells}
      />
      <CellChanges
        title={m.result_changed_evidence({ count: evidence.length })}
        cells={evidence}
      />
    </div>
  );
}

function CellChanges({
  title,
  cells,
}: {
  title: string;
  cells: readonly CellChange[];
}) {
  const [shown, setShown] = useState(CELLS_PER_STEP);
  if (cells.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader size="compact" title={title} />
      <Table
        aria-label={title}
        size="small"
        footer={
          cells.length > shown ? (
            <Button
              type="text"
              size="small"
              onClick={() => setShown((count) => count + CELLS_PER_STEP)}
            >
              {m.summary_unrated_more({ count: cells.length - shown })}
            </Button>
          ) : undefined
        }
      >
        <TableHeader>
          <tr>
            <TableHead fixed="start">{m.experiment_column_unit()}</TableHead>
            <TableHead>{m.observation_label()}</TableHead>
            <TableHead>{m.result_changed_column()}</TableHead>
            <TableHead>{m.release_compare_before()}</TableHead>
            <TableHead>{m.release_compare_after()}</TableHead>
          </tr>
        </TableHeader>
        <TableBody>
          {cells.slice(0, shown).map((cell) => (
            <TableRow key={`${cell.unit.id}:${cell.observation.id}`}>
              <TableCell fixed="start" cellSlot="title">
                {cell.unit.code}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {formatDay(cell.observation.observedOn)}
              </TableCell>
              <TableCell>
                <span className="flex flex-wrap gap-1">
                  {cell.kinds
                    .filter(
                      (kind) =>
                        !FOLLOWS_FROM[kind]?.some((cause) =>
                          cell.kinds.includes(cause),
                        ),
                    )
                    .map((kind) => (
                      <Tag key={kind} size="small">
                        {kindLabel(kind, cell)}
                      </Tag>
                    ))}
                </span>
              </TableCell>
              <TableCell>
                <CellStateValue state={cell.before} />
              </TableCell>
              <TableCell>
                <CellStateValue state={cell.after} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

interface ConditionText {
  label: () => string;
  /** For a value that is not shown as it is stored. */
  value?: (value: string, modelId: string) => string;
  /** For a condition that has a name for not being set. */
  empty?: () => string;
}

const classesText = (value: string, modelId: string) =>
  countedClassesLabel(value.split(";"), modelId);

const CONDITIONS: Record<ConditionField, ConditionText> = {
  experiment_name: { label: m.result_condition_experiment_name },
  plant_material: { label: m.experiment_field_plant_material },
  explant_type: { label: m.explant_type_label },
  base_medium: { label: m.base_medium_label },
  experiment_note: { label: m.experiment_field_notes },
  inoculated_on: { label: m.inoculated_label, value: formatDay },
  model_id: { label: m.model_label },
  model_classes: {
    label: m.result_condition_model_classes,
    value: classesText,
  },
  effective_version_id: {
    label: m.exp_version_column,
    value: identifierLabel,
    empty: m.exp_no_version,
  },
  baseline_mode: {
    label: m.measurement_denominator_label,
    value: (mode) => baselineModeLabel(mode as BaselineMode),
  },
  denominator_classes: {
    label: m.measurement_denominator_classes_label,
    value: classesText,
  },
  default_initial_count: { label: m.measurement_initial_count },
  counts_unclear: {
    label: m.experiment_field_counts_unclear,
    value: (counts) =>
      counts === "true" ? m.workbook_included() : m.workbook_excluded(),
  },
  treatment_id: { label: m.treatment_label },
  treatment: { label: m.result_condition_treatment_name },
  factor_name: { label: m.treatment_factor_label },
  factor_level: { label: m.treatment_level_label },
  factor_unit: { label: m.treatment_unit_label },
  treatment_note: { label: m.workbook_treatment_note },
  unit_code: { label: m.unit_code_label },
  observation_date: { label: m.observation_date_label, value: formatDay },
  observation_note: { label: m.result_condition_observation_note },
  numerator_classes: {
    label: m.measurement_numerator_label,
    value: classesText,
  },
};

function conditionText(
  value: ResultValue,
  field: ConditionField,
  modelId: string,
): string {
  const { value: text = (stored: string) => stored, empty } = CONDITIONS[field];
  return value === null || value === ""
    ? (empty ?? m.result_condition_empty)()
    : text(String(value), modelId);
}

function ConditionValue({
  change: { field, scope, subjects, before, after },
  modelId,
}: {
  change: ConditionChange;
  modelId: string;
}) {
  const whose = subjectLabels(scope, subjects);
  return (
    <span className="flex flex-col">
      <span>
        {fromTo({
          before: conditionText(before, field, modelId),
          after: conditionText(after, field, modelId),
        })}
      </span>
      {whose ? (
        <Text as="span" size="xs" type="tertiary">
          {whose}
        </Text>
      ) : null}
    </span>
  );
}

function SubjectsItem({
  change,
  subjects,
}: {
  change: SubjectChange["change"];
  subjects: readonly SubjectChange[];
}) {
  if (subjects.length === 0) return null;
  return (
    <DescriptionsItem
      label={
        change === "added"
          ? m.result_subjects_added()
          : m.result_subjects_removed()
      }
    >
      <span className="flex flex-col">
        {(["treatment", "observation", "unit"] as const).map((scope) => {
          const own = subjects.filter((item) => item.scope === scope);
          return own.length > 0 ? (
            <span key={scope}>{subjectLabels(scope, own)}</span>
          ) : null;
        })}
      </span>
    </DescriptionsItem>
  );
}

// A change to every unit of a large experiment is one change, not a page of codes.
const SUBJECTS_NAMED = 12;

/** Such as "Units: A-1, A-2 and 40 more". Nothing for the experiment itself. */
function subjectLabels(
  scope: ConditionChange["scope"],
  subjects: readonly { label: string }[],
): string | null {
  if (scope === "experiment") return null;
  const name = {
    treatment: m.treatments_label,
    observation: m.observation_list_label,
    unit: m.units_label,
  }[scope]();
  const named = subjects
    .slice(0, SUBJECTS_NAMED)
    .map(({ label }) => (scope === "observation" ? formatDay(label) : label));
  const more = subjects.length - named.length;
  return m.result_subjects({
    scope: name,
    names: formatList(
      more > 0 ? [...named, m.summary_unrated_more({ count: more })] : named,
    ),
  });
}

const KIND_LABELS = {
  count: m.result_change_count,
  classes: m.result_change_classes,
  denominator: m.result_change_denominator,
  rate: m.result_change_rate,
  source: m.result_change_source,
  exclusion: m.result_change_exclusion,
  unclear: m.result_change_unclear,
  events: m.result_change_events,
  photograph: m.result_change_photograph,
  annotation: m.result_change_annotation,
  manual: m.result_change_manual,
  detection: m.result_change_detection,
  dish: m.result_change_dish,
} as const satisfies Record<CellChangeKind, () => string>;

/** Changes that go without saying beside the ones that brought them about. */
const FOLLOWS_FROM: Partial<Record<CellChangeKind, readonly CellChangeKind[]>> =
  { classes: ["count"], rate: ["count", "denominator", "exclusion"] };

function kindLabel(kind: CellChangeKind, { before, after }: CellChange) {
  if (kind === "exclusion" && !(before.exclusion && after.exclusion))
    return after.exclusion
      ? m.result_change_excluded()
      : m.result_change_included();
  return KIND_LABELS[kind]();
}

function StatisticChange({
  before,
  after,
  measure,
}: Change<Statistic | null> & { measure: SummaryMeasure }) {
  const value = (statistic: Statistic | null) =>
    statistic ? (
      <span className="inline-flex items-baseline gap-2">
        {formatStatistic(statistic, measure)}
        <Text as="span" size="xs" type="tertiary">
          {m.summary_n({ count: statistic.n })}
        </Text>
      </span>
    ) : (
      <Absent />
    );
  return (
    <span className="inline-flex flex-col items-end whitespace-nowrap">
      <Text as="span" type="tertiary">
        {value(before)}
      </Text>
      {value(after)}
    </span>
  );
}

function CellStateValue({
  state: { count, denominator, rate, source, exclusion },
}: {
  state: CellState;
}) {
  if (count === null && !exclusion) return <Absent />;
  const details: ReactNode[] = [
    ...(rate === null ? [] : [formatRate(rate)]),
    ...(source ? [readingSourceLabel(source)] : []),
    ...(exclusion ? [exclusionLabel(exclusion)] : []),
  ];
  return (
    <span className="flex flex-col">
      <span className="whitespace-nowrap tabular-nums">
        {count === null ? <Absent /> : formatCount(count)}
        {denominator === null ? null : ` / ${formatCount(denominator)}`}
      </span>
      {details.length > 0 ? (
        <Text as="span" size="xs" type="tertiary">
          {details.join(" · ")}
        </Text>
      ) : null}
    </span>
  );
}
