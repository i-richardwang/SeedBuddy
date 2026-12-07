/** Choose a round step that fits at most six intervals above 300%. */
function rateStep(reach: number): number {
  if (reach <= 1) return 0.25;
  if (reach <= 3) return 0.5;
  const minimum = reach / 6;
  const magnitude = 10 ** Math.floor(Math.log10(minimum));
  for (const multiple of [1, 2, 5]) {
    const step = multiple * magnitude;
    if (step >= minimum) return step;
  }
  return 10 * magnitude;
}

/** All rate charts share these bounds and ticks, including the highest error bar. */
export function buildRateScale(maxRate: number): {
  top: number;
  ticks: number[];
} {
  const reach = Number.isFinite(maxRate) ? Math.max(1, maxRate) : 1;
  const step = rateStep(reach);
  const intervals = Math.ceil(reach / step);
  const top = Math.min(intervals * step, Number.MAX_VALUE);
  const ticks = Array.from({ length: intervals }, (_, i) => i * step);
  return { top, ticks: [...ticks, top] };
}
