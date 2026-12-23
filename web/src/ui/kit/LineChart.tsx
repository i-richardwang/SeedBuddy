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
import { axisFloor, axisLabelValues, errorWhisker } from "./chartAxis";
import { useValueAxisWidth } from "./chartText";
import { chartColor, Legend } from "./Legend";

interface LineChartProps {
  /** Index values that start a new line, so no stroke joins values that measure different things. */
  breaks?: readonly number[];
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
  tooltipValueFormatter: (
    value: number,
    context: { category: string; indexValue: number },
  ) => string;
  valueFormatter: (value: number) => string;
  /** Fixed value-axis ticks; omitted, Recharts picks them. */
  valueTicks?: number[];
  xAxisDomain: AxisDomain;
  yAxisDomain: AxisDomain;
}

// Also used as top plot margin so active dots at the top edge are not clipped.
const DOT_RADIUS = 5;

const segmentKey = (category: string, segment: number) =>
  `${category}/${segment}`;

export function LineChart({
  breaks = [],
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
  valueTicks,
  xAxisDomain,
  yAxisDomain,
}: LineChartProps) {
  const yAxisWidth = useValueAxisWidth(
    [
      ...axisLabelValues(yAxisDomain, valueTicks),
      ...data.flatMap((row) =>
        categories.flatMap((category) => {
          const value = row[category];
          if (value === undefined) return [];
          const spread = errorKey ? (row[errorKey(category)] ?? 0) : 0;
          return [value, value + spread];
        }),
      ),
    ],
    valueFormatter,
  );
  const floor = axisFloor(yAxisDomain);
  // Each stretch between breaks draws its own line, over the rows it holds a value in.
  const segments = Array.from({ length: breaks.length + 1 }, (_, i) => i);
  const plotted = data.map((row) => {
    const segment = breaks.filter((start) => (row[index] ?? 0) >= start).length;
    return {
      ...row,
      ...Object.fromEntries(
        categories.map((category) => [
          segmentKey(category, segment),
          row[category],
        ]),
      ),
    };
  });

  return (
    <figure className="ui-chart" style={{ height }}>
      <figcaption className="ui-chart-header">
        <span className="ui-chart-title">{title}</span>
        <Legend categories={categories} labels={labels} />
      </figcaption>
      <div className="ui-chart-plot">
        <ResponsiveContainer>
          <RechartsLineChart data={plotted} margin={{ top: DOT_RADIUS }}>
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
              ticks={valueTicks}
              type="number"
              width={yAxisWidth}
            />
            <Tooltip
              content={({ active, payload, label }) =>
                active && payload && payload.length > 0 ? (
                  <ChartTooltip
                    rows={payload.map((item) => {
                      const category = String(item.name);
                      return {
                        color: chartColor(categories.indexOf(category)),
                        label: labels[category]!,
                        value: tooltipValueFormatter(Number(item.value), {
                          category,
                          indexValue: Number(label),
                        }),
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
            {categories.flatMap((category, position) => {
              const color = chartColor(position);
              return segments.map((segment) => {
                const key = segmentKey(category, segment);
                // Render dots only for isolated points (missing both neighbors); contiguous segments draw as lines.
                const isolated = new Set(
                  plotted.flatMap((row, i) =>
                    row[key] !== undefined &&
                    plotted[i - 1]?.[key] === undefined &&
                    plotted[i + 1]?.[key] === undefined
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
                    dataKey={key}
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
                    key={key}
                    name={category}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    style={{ stroke: color }}
                  >
                    {errorKey && (
                      <ErrorBar
                        dataKey={(row: Partial<Record<string, number>>) =>
                          errorWhisker(row[key], row[errorKey(category)], floor)
                        }
                        direction="y"
                        isAnimationActive={false}
                        stroke={color}
                        strokeWidth={1}
                      />
                    )}
                  </Line>
                );
              });
            })}
            {children}
          </RechartsLineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
