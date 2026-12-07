import type { AxisDomain } from "recharts/types/util/types";

function bound(domain: AxisDomain, side: 0 | 1): number | undefined {
  if (!Array.isArray(domain)) return undefined;
  const value = domain[side];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Values the value axis may label beyond the data: explicit ticks and fixed domain bounds. Feed these to `useValueAxisWidth`. */
export function axisLabelValues(
  domain: AxisDomain,
  ticks: readonly number[] | undefined,
): number[] {
  return [
    ...(ticks ?? []),
    ...[bound(domain, 0), bound(domain, 1)].filter(
      (value): value is number => value !== undefined,
    ),
  ];
}

/** The fixed lower bound of a value axis, if it has one. */
export function axisFloor(domain: AxisDomain): number | undefined {
  return bound(domain, 0);
}

/**
 * Error-bar offsets `[below, above]` for a ±spread whisker, with the lower whisker clipped at the
 * axis floor so a spread larger than its value never draws under the baseline.
 * Returns null when there is nothing to draw.
 */
export function errorWhisker(
  value: number | null | undefined,
  spread: number | null | undefined,
  floor: number | undefined,
): [number, number] | null {
  if (value == null || spread == null || !(spread > 0)) return null;
  const below =
    floor === undefined ? spread : Math.max(0, Math.min(spread, value - floor));
  return [below, spread];
}
