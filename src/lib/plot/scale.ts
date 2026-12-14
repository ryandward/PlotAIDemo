/**
 * Scales, ticks and number formatting shared by every plot.
 *
 * Pure functions with no DOM access, so the geometry a plot is built from
 * can be reasoned about (and tested) without a canvas.
 */

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * A step size that lands ticks on round numbers: 1, 2 or 5 times a power of
 * ten, whichever gets closest to `count` ticks across the span.
 */
export function niceStep(span: number, count: number): number {
  if (!(span > 0) || count < 1) return 1;
  const rough = span / count;
  const power = Math.pow(10, Math.floor(Math.log10(rough)));
  const unit = rough / power;
  const nice = unit >= 5 ? 10 : unit >= 2 ? 5 : unit >= 1 ? 2 : 1;
  return nice * power;
}

/** Round tick values from 0 up to and including a rounded-up maximum. */
export function linearTicks(max: number, count: number): number[] {
  if (!(max > 0)) return [0];
  const step = niceStep(max, count);
  const ticks: number[] = [];
  for (let value = 0; value <= max + step * 0.5; value += step) ticks.push(value);
  return ticks;
}

/** The powers of ten that span `min`..`max`, for a log axis. */
export function logTicks(min: number, max: number): number[] {
  const ticks: number[] = [];
  const first = Math.floor(Math.log10(Math.max(min, 1e-12)));
  const last = Math.ceil(Math.log10(Math.max(max, 1e-12)));
  for (let power = first; power <= last; power++) ticks.push(Math.pow(10, power));
  return ticks;
}

/** Round tick positions across a genomic window, in base pairs. */
export function genomicTicks(start: number, end: number, count: number): number[] {
  const step = niceStep(end - start, count);
  const ticks: number[] = [];
  for (let value = Math.ceil(start / step) * step; value <= end; value += step) ticks.push(value);
  return ticks;
}

// ── Formatting ──────────────────────────────────────────────────────

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

/** A count in full, with thousands separators: 24,644. */
export function formatCount(value: number): string {
  return whole.format(Math.round(value));
}

function trim(value: number, digits: number): string {
  return value.toFixed(digits).replace(/\.0+$|(\.\d*?)0+$/, "$1");
}

/**
 * A count short enough for a bar's end label or an axis: 1,284 stays whole,
 * 12.9K and 4.2M take a suffix.
 */
export function formatCompact(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e9) return `${trim(value / 1e9, 1)}B`;
  if (magnitude >= 1e6) return `${trim(value / 1e6, 1)}M`;
  if (magnitude >= 1e4) return `${trim(value / 1e3, magnitude >= 1e5 ? 0 : 1)}K`;
  return formatCount(value);
}

/** A share of a whole, 0..1, as a percentage: 8.4%, or <0.1% for a sliver. */
export function formatShare(fraction: number): string {
  const percent = fraction * 100;
  if (percent > 0 && percent < 0.1) return "<0.1%";
  return `${trim(percent, percent >= 10 ? 0 : 1)}%`;
}

/** A signed value with a fixed number of decimals: +0.82, -0.14. */
export function formatSigned(value: number, digits = 2): string {
  return `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(digits)}`;
}

/** A genomic length in the unit that reads best: 840 bp, 12.4 kb, 1.2 Mb. */
export function formatSpan(basePairs: number): string {
  const magnitude = Math.abs(basePairs);
  if (magnitude >= 1e6) return `${trim(basePairs / 1e6, 2)} Mb`;
  if (magnitude >= 1e3) return `${trim(basePairs / 1e3, 1)} kb`;
  return `${formatCount(basePairs)} bp`;
}

/** A genomic position for an axis tick, in the unit the window calls for. */
export function formatPosition(basePairs: number, windowSpan: number): string {
  if (windowSpan >= 2e6) return `${trim(basePairs / 1e6, 1)} Mb`;
  if (windowSpan >= 2e4) return `${trim(basePairs / 1e6, 2)} Mb`;
  return `${trim(basePairs / 1e6, 3)} Mb`;
}
