import type { ReactNode } from "react";
import {
  CartesianGrid,
  Dot,
  ErrorBar,
  Line,
  LineChart as RechartsLineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AxisDomain } from "recharts/types/util/types";

import { ChartTooltip } from "./ChartTooltip";
import { useValueAxisWidth } from "./chartText";
import { chartColor, Legend } from "./Legend";

interface LineChartProps {
  categories: string[];
  errorKey?: (category: string) => string;
  /** Recharts elements rendered inside the plot after the lines (e.g. ReferenceLine). */
  children?: ReactNode;
  data: Partial<Record<string, number>>[];
  height: number;
  index: string;
  indexFormatter?: (value: number) => string;
  indexTicks?: number[];
  labels: Record<string, string>;
  title: string;
  tooltipLabelFormatter: (label: number) => ReactNode;
  tooltipValueFormatter: (value: number) => string;
  valueFormatter: (value: number) => string;
  xAxisDomain: AxisDomain;
  yAxisDomain: AxisDomain;
}

// Also used as top plot margin so active dots at the top edge are not clipped.
const DOT_RADIUS = 5;

export function LineChart({
  categories,
  errorKey,
  children,
  data,
  height,
  index,
  indexFormatter,
  indexTicks,
  labels,
  title,
  tooltipLabelFormatter,
  tooltipValueFormatter,
  valueFormatter,
  xAxisDomain,
  yAxisDomain,
}: LineChartProps) {
  const yAxisWidth = useValueAxisWidth(
    data.flatMap((row) =>
      categories.flatMap((category) => {
        const value = row[category];
        if (value === undefined) return [];
        const spread = errorKey ? (row[errorKey(category)] ?? 0) : 0;
        return [value, value + spread];
      }),
    ),
    valueFormatter,
  );

  return (
    <figure className="ui-chart" style={{ height }}>
      <figcaption className="ui-chart-header">
        <span className="ui-chart-title">{title}</span>
        <Legend categories={categories} labels={labels} />
      </figcaption>
      <div className="ui-chart-plot">
        <ResponsiveContainer>
          <RechartsLineChart data={data} margin={{ top: DOT_RADIUS }}>
            <CartesianGrid className="ui-chart-grid-lines" vertical={false} />
            <XAxis
              axisLine={false}
              className="ui-chart-label"
              dataKey={index}
              domain={xAxisDomain}
              interval={
                indexTicks && indexTicks.length <= 8
                  ? "preserveStartEnd"
                  : "equidistantPreserveStart"
              }
              minTickGap={16}
              padding={{ left: 32, right: 32 }}
              // Recharts renders tick labels outside the axis group, so apply ui-chart-label directly.
              tick={{
                className: "ui-chart-label",
                transform: "translate(0, 6)",
              }}
              tickFormatter={indexFormatter}
              tickLine={false}
              ticks={indexTicks}
              type="number"
            />
            <YAxis
              axisLine={false}
              className="ui-chart-label"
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
              type="number"
              width={yAxisWidth}
            />
            <Tooltip
              content={({ active, payload, label }) =>
                active && payload ? (
                  <ChartTooltip
                    rows={payload.map((item) => {
                      const category = String(item.dataKey);
                      return {
                        color: chartColor(categories.indexOf(category)),
                        label: labels[category]!,
                        value: tooltipValueFormatter(Number(item.value)),
                      };
                    })}
                    title={tooltipLabelFormatter(Number(label))}
                  />
                ) : null
              }
              cursor={{ stroke: "var(--color-fg-secondary)", strokeWidth: 1 }}
              isAnimationActive={false}
              position={{ y: 0 }}
              wrapperStyle={{ outline: "none" }}
            />
            {categories.map((category, position) => {
              const color = chartColor(position);
              // Render dots only for isolated points (missing both neighbors); contiguous segments draw as lines.
              const isolated = new Set(
                data.flatMap((row, i) =>
                  row[category] !== undefined &&
                  data[i - 1]?.[category] === undefined &&
                  data[i + 1]?.[category] === undefined
                    ? [i]
                    : [],
                ),
              );

              return (
                <Line
                  activeDot={(props) => (
                    <Dot
                      cx={props.cx}
                      cy={props.cy}
                      r={DOT_RADIUS}
                      stroke={props.stroke}
                      strokeWidth={props.strokeWidth}
                      style={{ fill: color }}
                    />
                  )}
                  dataKey={category}
                  dot={
                    isolated.size
                      ? (props) => {
                          if (!isolated.has(props.index)) return null;
                          return (
                            <Dot
                              cx={props.cx}
                              cy={props.cy}
                              r={DOT_RADIUS}
                              style={{ fill: color }}
                            />
                          );
                        }
                      : false
                  }
                  isAnimationActive={false}
                  key={category}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  style={{ stroke: color }}
                >
                  {errorKey && (
                    <ErrorBar
                      dataKey={errorKey(category)}
                      direction="y"
                      stroke={color}
                      strokeWidth={1}
                    />
                  )}
                </Line>
              );
            })}
            {children}
          </RechartsLineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
