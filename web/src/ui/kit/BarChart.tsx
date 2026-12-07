import type { ReactNode } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ErrorBar,
  BarChart as RechartsBarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AxisDomain } from "recharts/types/util/types";

import { ChartTooltip, type ChartTooltipRow } from "./ChartTooltip";
import { axisFloor, axisLabelValues, errorWhisker } from "./chartAxis";
import { fitText, useValueAxisWidth } from "./chartText";

export interface BarChartItem {
  key: string;
  label: string;
  color: string;
  value: number | null;
  /** Error bar half-range (±spread), or null if omitted; the lower whisker stops at a fixed axis floor. */
  spread: number | null;
}

interface BarChartTooltip {
  title: ReactNode;
  rows: ChartTooltipRow[];
}

interface BarChartProps {
  /** Replaces the plot, keeping the header and height, when there is nothing to draw. */
  empty?: ReactNode;
  extra?: ReactNode;
  height: number;
  items: BarChartItem[];
  title: string;
  tooltip: (item: BarChartItem) => BarChartTooltip | null;
  valueFormatter: (value: number) => string;
  valueTicks?: number[];
  yAxisDomain: AxisDomain;
}

const LABEL_GUTTER = 4;
const PLOT_MARGIN = 8;
const MAX_BAR_SIZE = 48;

function CategoryTick({
  label,
  slot,
  x,
  y,
}: {
  label: string;
  slot: number;
  x: number;
  y: number;
}) {
  const shown = fitText(label, slot - LABEL_GUTTER * 2);
  if (!shown) return null;
  return (
    <text className="ui-chart-label" dy={16} textAnchor="middle" x={x} y={y}>
      <title>{label}</title>
      {shown}
    </text>
  );
}

export function BarChart({
  empty,
  extra,
  height,
  items,
  title,
  tooltip,
  valueFormatter,
  valueTicks,
  yAxisDomain,
}: BarChartProps) {
  const axisWidth = useValueAxisWidth(
    [
      ...axisLabelValues(yAxisDomain, valueTicks),
      ...items.flatMap((item) =>
        item.value === null
          ? []
          : [item.value, item.value + (item.spread ?? 0)],
      ),
    ],
    valueFormatter,
  );
  const floor = axisFloor(yAxisDomain);
  return (
    <figure className="ui-chart" style={{ height }}>
      <figcaption className="ui-chart-header">
        <span className="ui-chart-title">{title}</span>
        {extra}
      </figcaption>
      {empty ? (
        <div className="ui-chart-plot ui-chart-empty">{empty}</div>
      ) : (
        <div className="ui-chart-plot">
          <ResponsiveContainer>
            <RechartsBarChart data={items} margin={{ top: PLOT_MARGIN }}>
              <CartesianGrid className="ui-chart-grid-lines" vertical={false} />
              <XAxis
                axisLine={false}
                dataKey="label"
                interval={0}
                tick={(props) => (
                  <CategoryTick
                    label={String(props.payload.value)}
                    slot={Number(props.width) / props.visibleTicksCount}
                    x={Number(props.x)}
                    y={Number(props.y)}
                  />
                )}
                tickLine={false}
              />
              <YAxis
                axisLine={false}
                domain={yAxisDomain}
                tick={(props) => (
                  <text
                    className="ui-chart-label"
                    dy={4}
                    textAnchor="start"
                    x={0}
                    y={Number(props.y)}
                  >
                    {valueFormatter(props.payload.value)}
                  </text>
                )}
                tickLine={false}
                ticks={valueTicks}
                type="number"
                width={axisWidth}
              />
              <Tooltip
                content={({ active, payload }) => {
                  const item = payload?.[0]?.payload as
                    BarChartItem | undefined;
                  const content = active && item ? tooltip(item) : null;
                  return content ? (
                    <ChartTooltip title={content.title} rows={content.rows} />
                  ) : null;
                }}
                cursor={{ fill: "var(--color-fill-tertiary)" }}
                isAnimationActive={false}
                wrapperStyle={{ outline: "none" }}
              />
              <Bar
                dataKey="value"
                isAnimationActive={false}
                maxBarSize={MAX_BAR_SIZE}
                radius={[4, 4, 0, 0]}
              >
                {items.map((item) => (
                  <Cell key={item.key} fill={item.color} />
                ))}
                <ErrorBar
                  dataKey={(item: BarChartItem) =>
                    errorWhisker(item.value, item.spread, floor)
                  }
                  direction="y"
                  isAnimationActive={false}
                  stroke="var(--color-fg-secondary)"
                  strokeWidth={1}
                  width={6}
                />
              </Bar>
            </RechartsBarChart>
          </ResponsiveContainer>
        </div>
      )}
    </figure>
  );
}
