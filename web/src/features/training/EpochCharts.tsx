import type { ReactNode } from "react";
import { ReferenceLine } from "recharts";

import type { EpochObservation } from "../../domain/training/history";
import { m } from "../../paraglide/messages";
import { Disclosure } from "../../ui/kit/Disclosure";
import { LineChart } from "../../ui/kit/LineChart";
import { Skeleton } from "../../ui/kit/Skeleton";
import { Text } from "../../ui/kit/Text";
import { formatDecimal } from "../../ui/numbers";

interface Series {
  key: string;
  label: () => string;
  value: (epoch: EpochObservation) => number | undefined;
}

interface Chart {
  key: string;
  title: () => string;
  series: Series[];
  /** Clamp Y-axis to [0, 1] for bounded metrics. */
  unit?: boolean;
  /** Use adaptive precision for small-magnitude metrics like learning rate. */
  adaptive?: boolean;
}

function formatAxisValue(value: number, adaptive?: boolean): string {
  if (!adaptive) return formatDecimal(value, 2);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs < 0.0001) return value.toExponential(1).replace(/\.0(?=e)/, "");
  if (abs < 0.01) return Number(value.toPrecision(2)).toString();
  return formatDecimal(value, 2);
}

function formatTooltipValue(value: number, adaptive?: boolean): string {
  if (!adaptive) return formatDecimal(value, 4);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs < 0.0001) return value.toExponential(2);
  if (abs < 0.01) return Number(value.toPrecision(4)).toString();
  return formatDecimal(value, 4);
}

function losses(split: "train" | "val"): Series[] {
  const components = [
    ["box", m.epoch_series_box_loss],
    ["classification", m.epoch_series_classification_loss],
    ["regression", m.epoch_series_regression_loss],
  ] as const;
  return components.map(([component, label]) => ({
    key: `${split}-${component}`,
    label,
    value: (epoch) => epoch[split]?.[component],
  }));
}

const CHARTS: Chart[] = [
  { key: "train", title: m.epoch_chart_train_loss, series: losses("train") },
  { key: "val", title: m.epoch_chart_val_loss, series: losses("val") },
  {
    key: "map",
    title: m.epoch_chart_map,
    unit: true,
    series: [
      {
        key: "map50",
        label: m.metric_map50,
        value: (epoch) => epoch.map50,
      },
      {
        key: "map50To95",
        label: m.metric_map50_95,
        value: (epoch) => epoch.map50To95,
      },
    ],
  },
  {
    key: "precision-recall",
    title: m.epoch_chart_precision_recall,
    unit: true,
    series: [
      {
        key: "precision",
        label: m.epoch_series_precision,
        value: (epoch) => epoch.precision,
      },
      {
        key: "recall",
        label: m.epoch_series_recall,
        value: (epoch) => epoch.recall,
      },
    ],
  },
];

const OPTIMIZER_CHARTS: Chart[] = [
  {
    key: "lr",
    title: m.parameter_lr0,
    adaptive: true,
    series: [
      {
        key: "learningRate",
        label: m.parameter_lr0,
        value: (epoch) => epoch.learningRate,
      },
    ],
  },
  {
    key: "fitness",
    title: m.epoch_fitness,
    series: [
      {
        key: "fitness",
        label: m.epoch_fitness,
        value: (epoch) => epoch.fitness,
      },
    ],
  },
];

const CHART_HEIGHT = 300;
// Match LineChart's 20px caption line-height + 20px figure gap so skeleton height equals CHART_HEIGHT.
const SKELETON_PLOT_HEIGHT = CHART_HEIGHT - 40;

export function EpochCharts({
  epochs,
  total,
  markedEpoch,
}: {
  epochs: EpochObservation[];
  total: number;
  markedEpoch: number | null;
}) {
  function measuredCharts(charts: Chart[]) {
    return charts.flatMap((chart) => {
      const series = chart.series.filter((metric) =>
        epochs.some((epoch) => metric.value(epoch) !== undefined),
      );
      return series.length ? [{ ...chart, series }] : [];
    });
  }
  const primary = measuredCharts(CHARTS);
  const optimizer = measuredCharts(OPTIMIZER_CHARTS);
  const charts = (items: Chart[]) => (
    <div className="grid gap-x-8 gap-y-6 laptop:grid-cols-2">
      {items.map((chart) => (
        <EpochChart
          key={chart.key}
          chart={chart}
          epochs={epochs}
          total={total}
          markedEpoch={markedEpoch}
        />
      ))}
    </div>
  );
  if (!primary.length) return charts(optimizer);
  return (
    <div className="flex flex-col gap-6">
      {charts(primary)}
      {optimizer.length > 0 && (
        <Disclosure title={optimizer.map((chart) => chart.title()).join(" · ")}>
          {charts(optimizer)}
        </Disclosure>
      )}
    </div>
  );
}

export function EpochChartsSkeleton() {
  return (
    <div aria-hidden className="grid gap-x-8 gap-y-6 laptop:grid-cols-2">
      {CHARTS.map((chart) => (
        <ChartFigure key={chart.key} title={chart.title()}>
          <Skeleton height={SKELETON_PLOT_HEIGHT} />
        </ChartFigure>
      ))}
    </div>
  );
}

function ChartFigure({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <figure className="flex min-w-0 flex-col gap-5">
      <Text as="figcaption" size="xs" type="secondary" weight="medium">
        {title}
      </Text>
      {children}
    </figure>
  );
}

function EpochChart({
  chart,
  epochs,
  total,
  markedEpoch,
}: {
  chart: Chart;
  epochs: EpochObservation[];
  total: number;
  markedEpoch: number | null;
}) {
  const { series } = chart;
  const data = epochs.flatMap((epoch, index) => [
    ...(index > 0 && epoch.epoch > epochs[index - 1]!.epoch + 1
      ? [{ epoch: epochs[index - 1]!.epoch + 1 }]
      : []),
    {
      epoch: epoch.epoch,
      ...Object.fromEntries(
        series.map((series) => [series.key, series.value(epoch)]),
      ),
    },
  ]);
  const categories = series.map((series) => series.key);
  const names = Object.fromEntries(
    series.map((series) => [series.key, series.label()]),
  );

  const xMax = Math.max(total, 2);

  return (
    <LineChart
      title={chart.title()}
      data={data}
      index="epoch"
      categories={categories}
      labels={names}
      height={CHART_HEIGHT}
      xAxisDomain={[1, xMax]}
      yAxisDomain={chart.unit ? [0, 1] : ["auto", "auto"]}
      valueFormatter={(value) => formatAxisValue(value, chart.adaptive)}
      tooltipLabelFormatter={(epoch) => m.epoch_label({ epoch })}
      tooltipValueFormatter={(value) =>
        formatTooltipValue(value, chart.adaptive)
      }
    >
      {markedEpoch !== null && (
        <ReferenceLine
          x={markedEpoch}
          stroke="var(--color-fg-quaternary)"
          strokeDasharray="4 3"
          label={{
            value: m.epoch_label({ epoch: markedEpoch }),
            position:
              markedEpoch > xMax * 0.68 ? "insideTopLeft" : "insideTopRight",
            className: "ui-chart-label",
          }}
        />
      )}
    </LineChart>
  );
}
