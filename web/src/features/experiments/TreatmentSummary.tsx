import { Link } from "@tanstack/react-router";
import { ArrowRightLeft, Divide } from "lucide-react";
import { type ReactNode, useState } from "react";

import { firstObservation } from "../../domain/experiments/analysis";
import type {
  CompositionChange,
  ExperimentSummary,
  Statistic,
  TreatmentDaySummary,
} from "../../domain/experiments/read-model";
import type {
  Experiment,
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import type { SummaryMeasure } from "../../domain/experiments/statistic";
import { summaryCell, summaryMeasure } from "../../domain/experiments/summary";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { useLoadedDialog } from "../../ui/hooks/useLoadedDialog";
import { Alert } from "../../ui/kit/Alert";
import { BarChart, type BarChartItem } from "../../ui/kit/BarChart";
import { Button } from "../../ui/kit/Button";
import { Card } from "../../ui/kit/Card";
import { Empty } from "../../ui/kit/Empty";
import { HelpTip } from "../../ui/kit/HelpTip";
import { Icon } from "../../ui/kit/Icon";
import { chartColor } from "../../ui/kit/Legend";
import { LineChart } from "../../ui/kit/LineChart";
import { Select } from "../../ui/kit/Select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/kit/Table";
import { Text } from "../../ui/kit/Text";
import { TextLink } from "../../ui/kit/TextLink";
import { ToggleGroup } from "../../ui/kit/ToggleGroup";
import { Tooltip } from "../../ui/kit/Tooltip";
import { countedClassesLabel } from "../../ui/model-names";
import { formatCount, formatDecimal, formatPercent } from "../../ui/numbers";
import {
  EvidenceDrawer,
  readEvidence,
  type ShownEvidence,
} from "./EvidenceDrawer";
import {
  baselineGapLabel,
  formatMeasure,
  formatStatistic,
  measurementFormula,
  observationLabel,
  rateNote,
  summaryMeasureLabel,
} from "./labels";
import { buildRateScale } from "./rate-scale";
import { TreatmentName } from "./TreatmentName";

const INLINE_UNRATED_LIMIT = 4;

export function TreatmentSummary({
  experiment: subject,
  treatments,
  observations,
  summary,
  extra,
  empty,
}: {
  experiment: Experiment;
  treatments: readonly Treatment[];
  observations: readonly ExperimentObservation[];
  summary: ExperimentSummary;
  /** Shown beside the measurement. */
  extra?: ReactNode;
  empty: ReactNode;
}) {
  const { id: experiment, modelId, measurement } = subject;
  const evidence = useLoadedDialog<{ evidence: ShownEvidence }>();
  const last = observations.at(-1);
  const [measure, setMeasure] = useState<SummaryMeasure>(() =>
    last ? summaryMeasure(summary, last.id) : "count",
  );
  const [chosen, setChosen] = useState(last?.id ?? null);
  const [unratedExpanded, setUnratedExpanded] = useState(false);
  const inView =
    observations.find((observation) => observation.id === chosen) ?? last;
  const hasNumbers = summary.cells.some((cell) => cell.count !== null);
  if (!inView || !hasNumbers) {
    return empty;
  }
  const cellOf = (treatment: Treatment, observation: ExperimentObservation) =>
    summaryCell(summary, treatment.id, observation.id);
  const showLongitudinal =
    observations.length >= 2 &&
    summary.cells.some((cell) => cell[measure] !== null);
  // Named by what the value is, since a visible proportion does not mean what a rate does.
  const measureLabel = summaryMeasureLabel(measure, summary.rateKind);
  const shownUnrated = unratedExpanded
    ? summary.unrated
    : summary.unrated.slice(0, INLINE_UNRATED_LIMIT);
  const hiddenUnrated = summary.unrated.length - shownUnrated.length;
  // Both charts share one rate axis, so equal rates sit at equal heights under the same labels.
  const rateScale = buildRateScale(
    Math.max(
      0,
      ...summary.cells.map((cell) =>
        cell.rate ? cell.rate.mean + (cell.rate.sd ?? 0) : 0,
      ),
    ),
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ToggleGroup
            aria-label={m.experiment_summary()}
            variant="outlined"
            options={(["rate", "count"] as const).map((value) => ({
              value,
              label: summaryMeasureLabel(value, summary.rateKind),
            }))}
            value={measure}
            onChange={setMeasure}
          />
          <HelpTip
            label={m.summary_notes_label()}
            title={
              <span className="flex max-w-xs flex-col gap-2">
                {measure === "rate" ? (
                  <span>{rateNote(measurement.baselineMode)}</span>
                ) : null}
                <span>{m.summary_note_statistics()}</span>
              </span>
            }
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Text as="span" size="xs" type="secondary">
            {measure === "rate"
              ? measurementFormula(measurement, modelId)
              : m.measurement_counted_classes({
                  classes: countedClassesLabel(
                    measurement.numeratorClasses,
                    modelId,
                  ),
                })}
          </Text>
          {extra}
        </div>
      </div>

      {measure === "rate" && summary.unrated.length > 0 ? (
        <Alert
          type="warning"
          title={m.summary_unrated_count({ count: summary.unrated.length })}
          description={
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {shownUnrated.map((unit) => (
                <TextLink
                  key={unit.id}
                  render={
                    <Link
                      to="/experiments/$experiment/$unit"
                      params={{ experiment, unit: unit.id }}
                    />
                  }
                >
                  {unit.code} · {baselineGapLabel(unit.gap)}
                </TextLink>
              ))}
              {summary.unrated.length > INLINE_UNRATED_LIMIT ? (
                <Button
                  type="text"
                  size="small"
                  onClick={() => setUnratedExpanded((current) => !current)}
                >
                  {unratedExpanded
                    ? m.exp_notes_collapse()
                    : m.summary_unrated_more({ count: hiddenUnrated })}
                </Button>
              ) : null}
            </div>
          }
        />
      ) : null}

      <div
        className={
          showLongitudinal
            ? "grid grid-cols-1 gap-4 laptop:grid-cols-2"
            : "grid grid-cols-1 gap-4"
        }
      >
        {showLongitudinal ? (
          <Card>
            <LongitudinalChart
              treatments={treatments}
              observations={observations}
              summary={summary}
              measure={measure}
              measureLabel={measureLabel}
              rateScale={rateScale}
            />
          </Card>
        ) : null}
        <Card>
          <SummaryChart
            treatments={treatments}
            observations={observations}
            inView={inView}
            baselineDay={
              measurement.baselineMode === "measured_day" &&
              inView.id === firstObservation(observations)?.id
            }
            measure={measure}
            measureLabel={measureLabel}
            rateScale={rateScale}
            summary={summary}
            onChange={setChosen}
          />
        </Card>
      </div>

      <Table aria-label={m.experiment_summary()} size="small">
        <TableHeader>
          <tr>
            <TableHead fixed="start" rowSpan={2} className="min-w-36">
              {m.treatment_label()}
            </TableHead>
            {observations.map((observation) => (
              <TableHead key={observation.id} colSpan={2} className="border-s">
                {observationLabel(observation)}
              </TableHead>
            ))}
          </tr>
          <tr>
            {observations.map((observation) => (
              <MeasureHeads key={observation.id} label={measureLabel} />
            ))}
          </tr>
        </TableHeader>
        <TableBody>
          {treatments.map((treatment) => (
            <TableRow key={treatment.id}>
              <TableCell fixed="start" cellSlot="title">
                <TreatmentName treatment={treatment} />
              </TableCell>
              {observations.map((observation) => {
                const cell = cellOf(treatment, observation);
                return (
                  <SummaryCells
                    key={observation.id}
                    statistic={statisticOf(cell, measure)}
                    change={cell?.compositionChange[measure] ?? null}
                    observations={observations}
                    measure={measure}
                    subject={m.evidence_open({
                      treatment: treatment.name,
                      day: observationLabel(observation),
                    })}
                    onOpen={() =>
                      evidence.show(
                        "evidence",
                        () => readEvidence(experiment, treatment, observation),
                        m.evidence_not_loaded(),
                      )
                    }
                  />
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {evidence.last ? (
        <EvidenceDrawer
          experiment={subject}
          observations={observations}
          measure={measure}
          shown={evidence.last.value}
          open={evidence.open}
          onClose={evidence.close}
        />
      ) : null}
    </div>
  );
}

function MeasureHeads({ label }: { label: string }) {
  return (
    <>
      <TableHead numeric className="min-w-28 border-s">
        {label}
      </TableHead>
      <TableHead numeric className="w-14">
        {m.summary_column_n()}
      </TableHead>
    </>
  );
}

function statisticOf(
  cell: TreatmentDaySummary | undefined,
  measure: SummaryMeasure,
): Statistic | null {
  if (!cell) return null;
  return measure === "rate" ? cell.rate : cell.count;
}

function SummaryCells({
  statistic,
  change,
  observations,
  measure,
  subject,
  onOpen,
}: {
  statistic: Statistic | null;
  change: CompositionChange | null;
  observations: readonly ExperimentObservation[];
  measure: SummaryMeasure;
  /** What pressing the number shows. */
  subject: string;
  onOpen: () => void;
}) {
  return (
    <>
      <TableCell numeric className="border-s whitespace-nowrap">
        <TextLink render={<button type="button" onClick={onOpen} />}>
          {statistic ? formatStatistic(statistic, measure) : <Absent />}
          <span className="sr-only"> {subject}</span>
        </TextLink>
      </TableCell>
      <TableCell numeric className="whitespace-nowrap">
        {statistic ? (
          <Text
            as="span"
            type="tertiary"
            className="inline-flex items-center justify-end gap-1"
          >
            {change ? (
              <CompositionMark change={change} observations={observations} />
            ) : null}
            {formatCount(statistic.n)}
          </Text>
        ) : (
          <Absent />
        )}
      </TableCell>
    </>
  );
}

/** Says that the mean rests on other units than it did before, which can move it by itself. */
function CompositionMark({
  change: { previousObservation, left, joined },
  observations,
}: {
  change: CompositionChange;
  observations: readonly ExperimentObservation[];
}) {
  const before = observations.find((day) => day.id === previousObservation)!;
  const note = m.composition_changed({
    day: observationLabel(before),
    left: formatCount(left),
    joined: formatCount(joined),
  });
  return (
    <Tooltip title={note}>
      <span className="inline-flex items-center">
        <Icon icon={ArrowRightLeft} size={12} aria-label={note} />
      </span>
    </Tooltip>
  );
}

const CHART_HEIGHT = 280;

type RateScale = ReturnType<typeof buildRateScale>;

function SummaryChart({
  treatments,
  observations,
  inView,
  baselineDay,
  measure,
  measureLabel,
  rateScale,
  summary,
  onChange,
}: {
  treatments: readonly Treatment[];
  observations: readonly ExperimentObservation[];
  inView: ExperimentObservation;
  /** Whether the day in view supplies the denominator, and so has no rate of its own. */
  baselineDay: boolean;
  measure: SummaryMeasure;
  measureLabel: string;
  rateScale: RateScale;
  summary: ExperimentSummary;
  onChange: (observation: string) => void;
}) {
  const statistics = new Map(
    treatments.map((treatment) => [
      treatment.id,
      statisticOf(summaryCell(summary, treatment.id, inView.id), measure),
    ]),
  );
  const items: BarChartItem[] = treatments.map((treatment) => {
    const statistic = statistics.get(treatment.id);
    return {
      key: treatment.id,
      label: treatment.name,
      color: chartColor(treatment.position - 1),
      value: statistic?.mean ?? null,
      spread: statistic?.sd ?? null,
    };
  });
  const rate = measure === "rate";
  // A day nobody has a rate for (the baseline day itself, typically) explains why instead of drawing an empty grid.
  const unrated = rate && items.every((item) => item.value === null);

  return (
    <BarChart
      title={m.summary_chart_title({ measure: measureLabel })}
      extra={
        observations.length > 1 ? (
          <Select
            aria-label={m.summary_chart_day()}
            size="small"
            className="w-36"
            popupWidth="content"
            options={observations.map((observation) => ({
              value: observation.id,
              label: observationLabel(observation),
            }))}
            value={inView.id}
            onChange={onChange}
          />
        ) : undefined
      }
      height={CHART_HEIGHT}
      items={items}
      valueFormatter={(value) =>
        measure === "rate" ? formatPercent(value) : formatDecimal(value, 1)
      }
      valueTicks={rate ? rateScale.ticks : undefined}
      yAxisDomain={[0, rate ? rateScale.top : "auto"]}
      empty={
        unrated ? (
          <Empty
            icon={Divide}
            title={
              baselineDay
                ? m.summary_rate_baseline_day()
                : m.summary_rate_none_on_day()
            }
          />
        ) : undefined
      }
      tooltip={(item) => {
        const statistic = statistics.get(item.key);
        if (!statistic) return null;
        return {
          title: (
            <span className="flex items-center justify-between gap-4">
              <span>{item.label}</span>
              <Text as="span" type="tertiary" weight="regular">
                {m.summary_n({ count: statistic.n })}
              </Text>
            </span>
          ),
          rows: [
            {
              color: item.color,
              label: m.summary_tooltip_mean(),
              value: formatStatistic(statistic, measure),
            },
          ],
        };
      }}
    />
  );
}

function LongitudinalChart({
  treatments,
  observations,
  summary,
  measure,
  measureLabel,
  rateScale,
}: Pick<
  Parameters<typeof TreatmentSummary>[0],
  "treatments" | "observations" | "summary"
> & {
  measure: SummaryMeasure;
  measureLabel: string;
  rateScale: RateScale;
}) {
  const labels = new Map(
    observations.map((day) => [
      Date.parse(day.observedOn),
      observationLabel(day),
    ]),
  );
  const data = observations.map((day) => {
    const point: Record<string, number> = { day: Date.parse(day.observedOn) };
    for (const treatment of treatments) {
      const statistic = summaryCell(summary, treatment.id, day.id)?.[measure];
      if (!statistic) continue;
      point[treatment.id] = statistic.mean;
      if (statistic.sd !== null) point[`${treatment.id}-sd`] = statistic.sd;
    }
    return point;
  });
  const byDay = new Map(
    observations.map((day) => [Date.parse(day.observedOn), day]),
  );
  const formatAxis = (value: number) =>
    measure === "rate" ? formatPercent(value) : formatDecimal(value, 1);
  const formatTooltip = (
    value: number,
    { category, indexValue }: { category: string; indexValue: number },
  ) => {
    const day = byDay.get(indexValue);
    const statistic = day
      ? summaryCell(summary, category, day.id)?.[measure]
      : null;
    if (!statistic) return formatMeasure(value, measure);
    return m.experiment_facts_joined({
      first: formatStatistic(statistic, measure),
      second: m.summary_n({ count: statistic.n }),
    });
  };
  const dayLabel = (time: number) => labels.get(time) ?? "";
  return (
    <LineChart
      categories={treatments.map((t) => t.id)}
      labels={Object.fromEntries(treatments.map((t) => [t.id, t.name]))}
      errorKey={(key) => `${key}-sd`}
      title={m.summary_longitudinal({ measure: measureLabel })}
      data={data}
      height={CHART_HEIGHT}
      index="day"
      indexTicks={[...labels.keys()]}
      indexFormatter={dayLabel}
      xAxisDomain={["dataMin", "dataMax"]}
      yAxisDomain={[0, measure === "rate" ? rateScale.top : "auto"]}
      valueTicks={measure === "rate" ? rateScale.ticks : undefined}
      tooltipLabelFormatter={dayLabel}
      tooltipValueFormatter={formatTooltip}
      valueFormatter={formatAxis}
    />
  );
}
