import { Link } from "@tanstack/react-router";
import { Divide } from "lucide-react";
import { type ReactNode, useState } from "react";

import type {
  ExperimentSummary,
  Statistic,
  TreatmentDaySummary,
} from "../../domain/experiments/read-model";
import type {
  ExperimentObservation,
  Treatment,
} from "../../domain/experiments/schema";
import {
  countingChanges,
  type SummaryMeasure,
  summaryCell,
  summaryMeasure,
} from "../../domain/experiments/summary";
import { m } from "../../paraglide/messages";
import { Absent } from "../../ui/Absent";
import { formatDay } from "../../ui/Day";
import { Alert } from "../../ui/kit/Alert";
import { BarChart, type BarChartItem } from "../../ui/kit/BarChart";
import { Button } from "../../ui/kit/Button";
import { Card } from "../../ui/kit/Card";
import { Empty } from "../../ui/kit/Empty";
import { HelpTip } from "../../ui/kit/HelpTip";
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
import { countedClassesLabel } from "../../ui/model-names";
import {
  formatCount,
  formatDecimal,
  formatPercent,
  formatRate,
} from "../../ui/numbers";
import {
  baselineGapLabel,
  observationLabel,
  summaryMeasureLabel,
} from "./labels";
import { buildRateScale } from "./rate-scale";
import { TreatmentName } from "./TreatmentName";

const INLINE_UNRATED_LIMIT = 4;

export function TreatmentSummary({
  experiment,
  modelId,
  treatments,
  observations,
  summary,
  empty,
}: {
  experiment: string;
  modelId: string;
  treatments: readonly Treatment[];
  observations: readonly ExperimentObservation[];
  summary: ExperimentSummary;
  empty: ReactNode;
}) {
  const last = observations.at(-1);
  const [measure, setMeasure] = useState<SummaryMeasure>(() =>
    last ? summaryMeasure(summary, last.id) : "count",
  );
  const [chosen, setChosen] = useState(last?.id ?? null);
  const [unratedExpanded, setUnratedExpanded] = useState(false);
  const inView =
    observations.find((observation) => observation.id === chosen) ?? last;
  const first = observations.find(
    (observation) => observation.id === summary.first,
  );
  const hasNumbers = summary.cells.some((cell) => cell.count !== null);
  if (!inView || !hasNumbers) {
    return empty;
  }
  const cellOf = (treatment: Treatment, observation: ExperimentObservation) =>
    summaryCell(summary, treatment.id, observation.id);
  const showLongitudinal =
    observations.length >= 2 &&
    summary.cells.some((cell) => cell[measure] !== null);
  const classLabels = observations.map((observation) =>
    countedClassesLabel(observation.countedClasses, modelId),
  );
  const sharedClasses =
    classLabels.length > 0 &&
    classLabels.every((label) => label === classLabels[0])
      ? classLabels[0]
      : null;
  const changes = countingChanges(observations);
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
              label: summaryMeasureLabel(value),
            }))}
            value={measure}
            onChange={setMeasure}
          />
          <HelpTip
            label={m.summary_notes_label()}
            title={
              <span className="flex max-w-xs flex-col gap-2">
                {measure === "rate" && first ? (
                  <span>
                    {m.summary_note_rate({ day: formatDay(first.observedOn) })}
                  </span>
                ) : null}
                <span>{m.summary_note_statistics()}</span>
                {showLongitudinal && changes.length > 0 ? (
                  <span>{m.summary_note_series()}</span>
                ) : null}
              </span>
            }
          />
        </div>
        {sharedClasses ? (
          <Text as="span" size="xs" type="secondary">
            {m.observation_counted_classes_value({ classes: sharedClasses })}
          </Text>
        ) : null}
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
              changes={changes}
              modelId={modelId}
              measure={measure}
              rateScale={rateScale}
            />
          </Card>
        ) : null}
        <Card>
          <SummaryChart
            treatments={treatments}
            observations={observations}
            inView={inView}
            measure={measure}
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
            {observations.map((observation, index) => {
              const classes = classLabels[index]!;
              return (
                <TableHead
                  key={observation.id}
                  colSpan={2}
                  className="border-s"
                >
                  <span className="inline-flex items-center justify-center gap-1">
                    <span>{observationLabel(observation)}</span>
                    {!sharedClasses ? (
                      <HelpTip
                        size={12}
                        label={m.observation_counted_classes_label()}
                        title={m.observation_counted_classes_value({ classes })}
                      />
                    ) : null}
                  </span>
                </TableHead>
              );
            })}
          </tr>
          <tr>
            {observations.map((observation) => (
              <MeasureHeads key={observation.id} measure={measure} />
            ))}
          </tr>
        </TableHeader>
        <TableBody>
          {treatments.map((treatment) => (
            <TableRow key={treatment.id}>
              <TableCell fixed="start" cellSlot="title">
                <TreatmentName treatment={treatment} />
              </TableCell>
              {observations.map((observation) => (
                <SummaryCells
                  key={observation.id}
                  statistic={statisticOf(
                    cellOf(treatment, observation),
                    measure,
                  )}
                  measure={measure}
                />
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function MeasureHeads({ measure }: { measure: SummaryMeasure }) {
  return (
    <>
      <TableHead numeric className="min-w-28 border-s">
        {summaryMeasureLabel(measure)}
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

function formatMeasure(value: number, measure: SummaryMeasure): string {
  return measure === "rate" ? formatRate(value) : formatDecimal(value, 1);
}

function formatStatistic(statistic: Statistic, measure: SummaryMeasure) {
  const mean = formatMeasure(statistic.mean, measure);
  return statistic.sd === null
    ? mean
    : m.summary_mean_sd({ mean, sd: formatMeasure(statistic.sd, measure) });
}

function SummaryCells({
  statistic,
  measure,
}: {
  statistic: Statistic | null;
  measure: SummaryMeasure;
}) {
  return (
    <>
      <TableCell numeric className="border-s whitespace-nowrap">
        {statistic ? formatStatistic(statistic, measure) : <Absent />}
      </TableCell>
      <TableCell numeric className="whitespace-nowrap">
        {statistic ? (
          <Text as="span" type="tertiary">
            {formatCount(statistic.n)}
          </Text>
        ) : (
          <Absent />
        )}
      </TableCell>
    </>
  );
}

const CHART_HEIGHT = 280;

type RateScale = ReturnType<typeof buildRateScale>;

function SummaryChart({
  treatments,
  observations,
  inView,
  measure,
  rateScale,
  summary,
  onChange,
}: {
  treatments: readonly Treatment[];
  observations: readonly ExperimentObservation[];
  inView: ExperimentObservation;
  measure: SummaryMeasure;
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
      title={m.summary_chart_title({ measure: summaryMeasureLabel(measure) })}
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
              inView.id === summary.first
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
  changes,
  modelId,
  measure,
  rateScale,
}: Pick<
  Parameters<typeof TreatmentSummary>[0],
  "treatments" | "observations" | "summary" | "modelId"
> & {
  changes: readonly ExperimentObservation[];
  measure: SummaryMeasure;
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
  // Values of different classes share the plot, so each day then names what it counted.
  const tooltipTitle = (time: number) => {
    const day = byDay.get(time);
    return day && changes.length > 0
      ? m.observation_heading({
          day: dayLabel(time),
          question: countedClassesLabel(day.countedClasses, modelId),
        })
      : dayLabel(time);
  };
  return (
    <LineChart
      breaks={changes.map((day) => Date.parse(day.observedOn))}
      categories={treatments.map((t) => t.id)}
      labels={Object.fromEntries(treatments.map((t) => [t.id, t.name]))}
      errorKey={(key) => `${key}-sd`}
      title={m.summary_longitudinal({ measure: summaryMeasureLabel(measure) })}
      data={data}
      height={CHART_HEIGHT}
      index="day"
      indexTicks={[...labels.keys()]}
      indexFormatter={dayLabel}
      xAxisDomain={["dataMin", "dataMax"]}
      yAxisDomain={[0, measure === "rate" ? rateScale.top : "auto"]}
      valueTicks={measure === "rate" ? rateScale.ticks : undefined}
      tooltipLabelFormatter={tooltipTitle}
      tooltipValueFormatter={formatTooltip}
      valueFormatter={formatAxis}
    />
  );
}
