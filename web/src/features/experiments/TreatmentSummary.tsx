import { Link } from "@tanstack/react-router";
import { Info } from "lucide-react";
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
  const shownUnrated = unratedExpanded
    ? summary.unrated
    : summary.unrated.slice(0, INLINE_UNRATED_LIMIT);
  const hiddenUnrated = summary.unrated.length - shownUnrated.length;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ToggleGroup
            aria-label={m.experiment_summary()}
            options={(["rate", "count"] as const).map((value) => ({
              value,
              label: summaryMeasureLabel(value),
            }))}
            value={measure}
            onChange={setMeasure}
          />
          <Tooltip
            title={
              <span className="flex max-w-xs flex-col gap-1.5">
                {measure === "rate" && first ? (
                  <span>
                    {m.summary_note_rate({ day: formatDay(first.observedOn) })}
                  </span>
                ) : null}
                <span>{m.summary_note_statistics()}</span>
              </span>
            }
          >
            <Text
              as="span"
              type="tertiary"
              className="inline-flex cursor-help items-center"
            >
              <Icon icon={Info} size={14} />
            </Text>
          </Tooltip>
        </div>
        {sharedClasses ? (
          <Text as="span" size="xs" type="secondary">
            {m.observation_counted_classes_label()}: {sharedClasses}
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
              measure={measure}
            />
          </Card>
        ) : null}
        <Card>
          <SummaryChart
            treatments={treatments}
            observations={observations}
            inView={inView}
            measure={measure}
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
                  className={index > 0 ? "border-s" : undefined}
                >
                  <span className="inline-flex items-center justify-center gap-1">
                    <span>{observationLabel(observation)}</span>
                    {!sharedClasses ? (
                      <Tooltip
                        title={`${m.observation_counted_classes_label()}: ${classes}`}
                      >
                        <Text
                          as="span"
                          type="tertiary"
                          className="inline-flex items-center"
                        >
                          <Icon icon={Info} size={12} />
                        </Text>
                      </Tooltip>
                    ) : null}
                  </span>
                </TableHead>
              );
            })}
          </tr>
          <tr>
            {observations.map((observation, index) => (
              <MeasureHeads
                key={observation.id}
                measure={measure}
                separated={index > 0}
              />
            ))}
          </tr>
        </TableHeader>
        <TableBody>
          {treatments.map((treatment) => (
            <TableRow key={treatment.id}>
              <TableCell fixed="start" cellSlot="title">
                <TreatmentName treatment={treatment} />
              </TableCell>
              {observations.map((observation, index) => (
                <SummaryCells
                  key={observation.id}
                  statistic={statisticOf(
                    cellOf(treatment, observation),
                    measure,
                  )}
                  measure={measure}
                  separated={index > 0}
                />
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function MeasureHeads({
  measure,
  separated,
}: {
  measure: SummaryMeasure;
  separated: boolean;
}) {
  return (
    <>
      <TableHead
        numeric
        className={separated ? "min-w-28 border-s" : "min-w-28"}
      >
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
  separated,
}: {
  statistic: Statistic | null;
  measure: SummaryMeasure;
  separated: boolean;
}) {
  return (
    <>
      <TableCell numeric className={separated ? "border-s" : undefined}>
        {statistic ? formatStatistic(statistic, measure) : <Absent />}
      </TableCell>
      <TableCell numeric>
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
const RATE_TICK = 0.25;

function SummaryChart({
  treatments,
  observations,
  inView,
  measure,
  summary,
  onChange,
}: {
  treatments: readonly Treatment[];
  observations: readonly ExperimentObservation[];
  inView: ExperimentObservation;
  measure: SummaryMeasure;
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
  const reach = Math.max(
    0,
    ...items.map((item) => (item.value ?? 0) + (item.spread ?? 0)),
  );
  // Scale rate y-axis to at least 100%, rounding up in 25% steps to fit error bars.
  const rateTop = Math.max(1, Math.ceil(reach / RATE_TICK) * RATE_TICK);
  const ticks =
    measure === "rate"
      ? Array.from({ length: 5 }, (_, index) => (index * rateTop) / 4)
      : undefined;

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
      valueTicks={ticks}
      yAxisDomain={[0, measure === "rate" ? rateTop : "auto"]}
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
}: Pick<
  Parameters<typeof TreatmentSummary>[0],
  "treatments" | "observations" | "summary"
> & { measure: SummaryMeasure }) {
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
  const format = (value: number) => formatMeasure(value, measure);
  const dayLabel = (time: number) => labels.get(time) ?? "";
  return (
    <LineChart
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
      yAxisDomain={[0, "auto"]}
      tooltipLabelFormatter={dayLabel}
      tooltipValueFormatter={format}
      valueFormatter={format}
    />
  );
}
