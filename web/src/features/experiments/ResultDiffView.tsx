import { type ReactNode, useState } from "react";

import type { Statistic } from "../../domain/experiments/read-model";
import type {
  CellChange,
  CellChangeKind,
  CellState,
  Change,
  ResultDiff,
} from "../../domain/experiments/release-diff";
import { isSameResult } from "../../domain/experiments/release-diff";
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
import { formatCount, formatRate } from "../../ui/numbers";
import {
  exclusionLabel,
  formatStatistic,
  measurementFormula,
  rateLabel,
  readingSourceLabel,
} from "./labels";

// Another model version can change every reading; the first ones are enough to see what happened.
const CELLS_PER_STEP = 50;

const fromTo = ({ before, after }: Change<string>) =>
  m.change_from_to({ before, after });

/** What differs between two results of one experiment: its settings, its statistics, its readings. */
export function ResultDiffView({
  diff,
  modelId,
}: {
  diff: ResultDiff;
  modelId: string;
}) {
  const [shown, setShown] = useState(CELLS_PER_STEP);
  if (isSameResult(diff))
    return (
      <EmptyPlace variant="outlined">
        <Empty
          title={m.release_same()}
          description={m.release_same_description()}
        />
      </EmptyPlace>
    );
  const { measurement, countsUnclear, modelVersion, rateKind } = diff;
  const kinds = {
    before: rateLabel(rateKind.before),
    after: rateLabel(rateKind.after),
  };
  const rateHeading =
    kinds.before === kinds.after ? kinds.after : fromTo(kinds);
  const unclear = (counts: boolean) =>
    counts ? m.workbook_included() : m.workbook_excluded();
  const version = (id: string | null) =>
    id === null ? m.exp_no_version() : identifierLabel(id);
  return (
    <div className="flex flex-col gap-6">
      {measurement || countsUnclear || modelVersion ? (
        <Descriptions>
          {measurement ? (
            <DescriptionsItem label={m.measurement_label()}>
              {fromTo({
                before: measurementFormula(measurement.before, modelId),
                after: measurementFormula(measurement.after, modelId),
              })}
            </DescriptionsItem>
          ) : null}
          {countsUnclear ? (
            <DescriptionsItem label={m.experiment_field_counts_unclear()}>
              {fromTo({
                before: unclear(countsUnclear.before),
                after: unclear(countsUnclear.after),
              })}
            </DescriptionsItem>
          ) : null}
          {modelVersion ? (
            <DescriptionsItem label={m.exp_version_column()}>
              {fromTo({
                before: version(modelVersion.before),
                after: version(modelVersion.after),
              })}
            </DescriptionsItem>
          ) : null}
        </Descriptions>
      ) : null}

      {diff.treatments.length > 0 ? (
        <section className="flex flex-col gap-3">
          <SectionHeader
            size="compact"
            title={m.result_changed_statistics({
              count: diff.treatments.length,
            })}
          />
          <Table
            aria-label={m.result_changed_statistics({
              count: diff.treatments.length,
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
              {diff.treatments.map(
                ({ treatment, observation, before, after }) => (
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
                ),
              )}
            </TableBody>
          </Table>
        </section>
      ) : null}

      {diff.cells.length > 0 ? (
        <section className="flex flex-col gap-3">
          <SectionHeader
            size="compact"
            title={m.result_changed_cells({ count: diff.cells.length })}
          />
          <Table
            aria-label={m.result_changed_cells({ count: diff.cells.length })}
            size="small"
            footer={
              diff.cells.length > shown ? (
                <Button
                  type="text"
                  size="small"
                  onClick={() => setShown((count) => count + CELLS_PER_STEP)}
                >
                  {m.summary_unrated_more({
                    count: diff.cells.length - shown,
                  })}
                </Button>
              ) : undefined
            }
          >
            <TableHeader>
              <tr>
                <TableHead fixed="start">
                  {m.experiment_column_unit()}
                </TableHead>
                <TableHead>{m.observation_label()}</TableHead>
                <TableHead>{m.result_changed_column()}</TableHead>
                <TableHead>{m.release_compare_before()}</TableHead>
                <TableHead>{m.release_compare_after()}</TableHead>
              </tr>
            </TableHeader>
            <TableBody>
              {diff.cells.slice(0, shown).map((cell) => (
                <TableRow key={`${cell.unit.id}:${cell.observation.id}`}>
                  <TableCell fixed="start" cellSlot="title">
                    {cell.unit.code}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatDay(cell.observation.observedOn)}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {cell.kinds.map((kind) => (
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
      ) : null}
    </div>
  );
}

const KIND_LABELS = {
  count: m.result_change_count,
  source: m.result_change_source,
  excluded: m.result_change_excluded,
  included: m.result_change_included,
  exclusion: m.result_change_exclusion,
  denominator: m.result_change_denominator,
  photograph: m.result_change_photograph,
  evidence: m.result_change_evidence,
} as const satisfies Record<Exclude<CellChangeKind, "treatment">, () => string>;

function kindLabel(kind: CellChangeKind, { treatment }: CellChange): string {
  // Only a unit that has a treatment in both results can have moved.
  return kind === "treatment"
    ? m.result_change_treatment({
        before: treatment.before!,
        after: treatment.after!,
      })
    : KIND_LABELS[kind]();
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
