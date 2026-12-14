/**
 * Dumbbell on a log axis: two values per row, joined by a line.
 *
 * For a pair of counts that spans orders of magnitude. Bars would be wrong
 * here: a bar's length only means something from a zero baseline, and a log
 * axis has none. A dot encodes position, which a log axis handles honestly,
 * and the line between the two dots shows which is larger and by how much.
 */

import { clamp, formatCompact, logTicks } from "../lib/plot/scale";
import type { Mark, PaintContext, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import { TEXT_LABEL, TEXT_TICK, fitText, hairline, mono, sans } from "./draw";

export interface DumbbellRow {
  key: string;
  label: string;
  /** The value drawn in the "down" colour. */
  low: number;
  /** The value drawn in the "up" colour. */
  high: number;
}

export interface DumbbellInput {
  rows: readonly DumbbellRow[];
  gutter: number;
  /** The row that stays marked after a click. */
  selectedKey?: string | null;
}

export interface DumbbellDot extends Mark {
  row: number;
  side: "low" | "high";
  value: number;
}

interface DumbbellScene {
  input: DumbbellInput;
  dots: DumbbellDot[];
  ticks: number[];
  /** Maps a count to an x position. */
  x: (value: number) => number;
  bottom: number;
}

const ROW_HEIGHT = 30;
const AXIS_HEIGHT = 30;
const DOT_RADIUS = 5;
/** A dot is a pinpoint, so its hit target is this wide whatever it is drawn at. */
const HIT = 24;
const PAD_RIGHT = 24;

function layout(input: DumbbellInput, size: PlotSize): DumbbellScene {
  let min = Infinity;
  let max = 0;
  for (const row of input.rows) {
    for (const value of [row.low, row.high]) {
      if (value > 0) min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (!Number.isFinite(min)) min = 1;
  // The axis starts on the power of ten under the smallest value and ends a
  // little past the largest, so the last decade is not mostly empty.
  const first = Math.floor(Math.log10(min));
  const last = Math.log10(Math.max(max, min * 10) * 1.6);
  const span = last - first || 1;
  const ticks = logTicks(Math.pow(10, first), Math.pow(10, last)).filter((tick) => Math.log10(tick) <= last);
  const left = input.gutter + DOT_RADIUS + 2;
  const width = Math.max(0, size.width - left - PAD_RIGHT);
  // A count of zero has no place on a log axis; it is pinned to the left edge.
  const x = (value: number) => left + clamp((Math.log10(Math.max(value, Math.pow(10, first))) - first) / span, 0, 1) * width;

  const dots: DumbbellDot[] = [];
  input.rows.forEach((row, index) => {
    const cy = index * ROW_HEIGHT + ROW_HEIGHT / 2;
    for (const side of ["low", "high"] as const) {
      const value = row[side];
      dots.push({
        key: `${row.key}:${side}`,
        row: index,
        side,
        value,
        x: x(value) - HIT / 2,
        y: cy - HIT / 2,
        w: HIT,
        h: HIT,
      });
    }
  });
  return { input, dots, ticks, x, bottom: input.rows.length * ROW_HEIGHT };
}

function paint({ ctx, scene, tokens, wash, activeKey, keyboard }: PaintContext<DumbbellScene>): void {
  const { input, dots, ticks, bottom } = scene;
  const active = activeKey ? dots.find((dot) => dot.key === activeKey) ?? null : null;

  ctx.font = mono(tokens, TEXT_TICK);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.fillStyle = tokens.muted;
  for (const tick of ticks) {
    const x = scene.x(tick);
    hairline(ctx, x, 0, x, bottom + 4, tokens.border);
    ctx.fillText(formatCompact(tick), x, bottom + 10);
  }

  input.rows.forEach((row, index) => {
    const cy = index * ROW_HEIGHT + ROW_HEIGHT / 2;
    const rowActive = active !== null && active.row === index;
    const selected = input.selectedKey === row.key;

    ctx.font = sans(tokens, TEXT_LABEL);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = rowActive || selected ? tokens.text : tokens.muted;
    ctx.fillText(fitText(ctx, row.label, input.gutter - 12), input.gutter - 12, cy);

    const xLow = scene.x(row.low);
    const xHigh = scene.x(row.high);
    ctx.strokeStyle = rowActive || selected ? tokens.muted : tokens.borderStrong;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(xLow, cy);
    ctx.lineTo(xHigh, cy);
    ctx.stroke();

    // The surface ring keeps two dots legible where they overlap.
    for (const [x, color, side] of [[xLow, tokens.down, "low"], [xHigh, tokens.up, "high"]] as const) {
      const isActive = active !== null && active.row === index && active.side === side;
      const radius = DOT_RADIUS + (isActive ? 1.5 * wash(active.key) : 0);
      ctx.fillStyle = tokens.raised;
      ctx.beginPath();
      ctx.arc(x, cy, radius + 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, cy, radius, 0, Math.PI * 2);
      ctx.fill();
      if (isActive && keyboard) {
        ctx.strokeStyle = tokens.interactive;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, cy, radius + 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  });
}

export function dumbbellSpec(input: DumbbellInput): PlotSpec<DumbbellScene, DumbbellDot> {
  return {
    height: () => Math.max(1, input.rows.length) * ROW_HEIGHT + AXIS_HEIGHT,
    layout: (size) => layout(input, size),
    paint,
    marks: (scene) => scene.dots,
    // Nearest dot in the row under the pointer: the reader aims at a row,
    // and only has to be closest to a dot, not on it.
    hitTest: (scene, x, y) => {
      const row = Math.floor(y / ROW_HEIGHT);
      if (row < 0 || row >= scene.input.rows.length) return null;
      let best: DumbbellDot | null = null;
      let bestDistance = Infinity;
      for (const dot of scene.dots) {
        if (dot.row !== row) continue;
        const distance = Math.abs(dot.x + dot.w / 2 - x);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = dot;
        }
      }
      return best;
    },
  };
}
