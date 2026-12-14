/**
 * Stacked horizontal bars: several wholes split the same way, on one axis.
 *
 * Eleven tissues, each a genome divided among chromatin states. The axis
 * carries the values, so segments are not labelled; a 2px gap in the surface
 * colour separates them. Colour is the composite state palette from
 * tokens.css (hue is the functional category, lightness the state).
 *
 * A stack is good at showing a split and bad at comparing one part across
 * rows, because every segment but the first starts somewhere different. So
 * a series can be isolated: its segments slide to the baseline, the others
 * close to nothing, and the axis rescales to that series alone. The widths
 * are sprung, so the reader watches the stack become a ranked bar chart.
 */

import type { Mark, PaintContext, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import { formatShare, niceStep } from "../lib/plot/scale";
import { GAP, TEXT_LABEL, TEXT_TICK, fitText, hairline, mono, ring, sans } from "./draw";

export interface StackSeries {
  key: string;
  /** Index into the state palette (1..13). */
  state: number;
}

export interface StackRow {
  key: string;
  label: string;
  /** One value per series, in series order. */
  values: readonly number[];
  /** Printed at the end of the row: what the bar leaves out. */
  endNote: string;
}

export interface StackedInput {
  series: readonly StackSeries[];
  rows: readonly StackRow[];
  gutter: number;
  /** The series that keeps its colour while the others recede. */
  isolated: string | null;
  /** The segment that stays ringed after a click. */
  selected?: { row: number; series: number } | null;
}

export interface StackSegment extends Mark {
  row: number;
  series: number;
  /** This segment's share of its row, 0..1. */
  share: number;
  /** The fraction of the track it is drawn at: its share, rescaled to the axis. */
  fraction: number;
}

interface StackedScene {
  input: StackedInput;
  segments: StackSegment[];
  track: number;
  bottom: number;
  /** The share at the right end of the axis: 1 for a full stack. */
  domain: number;
  ticks: number[];
}

const ROW_HEIGHT = 34;
const BAR_HEIGHT = 20;
const AXIS_HEIGHT = 28;
/** Room at the right for each row's end note. */
const NOTE_ROOM = 132;
/** About how many ticks an isolated series' axis aims for. */
const TICK_TARGET = 4;
/** How far the other series fade while one is hovered. */
const HOVER_RECEDE = 0.4;

function layout(input: StackedInput, size: PlotSize): StackedScene {
  const track = Math.max(0, size.width - input.gutter - NOTE_ROOM);
  const isolated = input.isolated === null ? -1 : input.series.findIndex((series) => series.key === input.isolated);

  const shares = input.rows.map((row) => {
    const total = row.values.reduce((sum, value) => sum + value, 0);
    return row.values.map((value) => (total > 0 ? value / total : 0));
  });

  // A full stack runs 0 to 100% in quarters. Isolated, the axis ends at a
  // round number just past the largest share and ticks on round numbers, so
  // a state that covers 2% of the genome still fills the plot.
  let step = 0.25;
  let domain = 1;
  if (isolated >= 0) {
    const largest = Math.max(0, ...shares.map((row) => row[isolated]));
    step = niceStep(largest || 1, TICK_TARGET);
    domain = Math.max(step, Math.ceil(largest / step - 1e-9) * step);
  }
  const ticks: number[] = [];
  for (let tick = 0; tick <= domain + step * 1e-6; tick += step) ticks.push(tick);

  const segments: StackSegment[] = [];
  shares.forEach((row, r) => {
    let x = input.gutter;
    row.forEach((share, s) => {
      const fraction = isolated < 0 ? share : s === isolated ? share / domain : 0;
      const width = fraction * track;
      segments.push({
        key: `${r}:${s}`,
        row: r,
        series: s,
        share,
        fraction,
        x,
        y: r * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2,
        w: width,
        h: BAR_HEIGHT,
      });
      x += width;
    });
  });
  return { input, segments, track, bottom: input.rows.length * ROW_HEIGHT, domain, ticks };
}

function paint({ ctx, scene, tokens, values, wash, activeKey, keyboard }: PaintContext<StackedScene>): void {
  const { input, segments, track, bottom, ticks, domain } = scene;
  const seriesCount = input.series.length;
  const active = activeKey ? segments.find((segment) => segment.key === activeKey) ?? null : null;
  const strength = active ? wash(active.key) : 0;

  // Gridlines first, so the bars sit on them.
  ctx.font = mono(tokens, TEXT_TICK);
  ctx.textBaseline = "top";
  ctx.fillStyle = tokens.muted;
  ticks.forEach((tick, index) => {
    const x = input.gutter + (tick / domain) * track;
    hairline(ctx, x, 0, x, bottom + 4, tokens.border);
    ctx.textAlign = index === 0 ? "left" : index === ticks.length - 1 ? "right" : "center";
    ctx.fillText(formatShare(tick), x, bottom + 10);
  });

  input.rows.forEach((row, r) => {
    const middle = r * ROW_HEIGHT + ROW_HEIGHT / 2;
    const rowActive = active !== null && active.row === r;

    ctx.font = sans(tokens, TEXT_LABEL);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = rowActive ? tokens.text : tokens.muted;
    ctx.fillText(fitText(ctx, row.label, input.gutter - 12), input.gutter - 12, middle);

    // Each segment's width is sprung, so the bar is re-flowed from the left
    // every frame: the segments stay flush while they move.
    let x = input.gutter;
    for (let s = 0; s < seriesCount; s++) {
      const width = values[r * seriesCount + s] * track;
      if (width > 0.25) {
        // Hovering a state lights it in every row and pushes the others back.
        ctx.globalAlpha = active && s !== active.series ? 1 - (1 - HOVER_RECEDE) * strength : 1;
        ctx.fillStyle = tokens.states[input.series[s].state];
        // The surface gap. A sliver thinner than the gap is drawn whole:
        // better a touching sliver than a vanished one.
        const drawn = width > GAP * 2 ? width - GAP : width;
        ctx.beginPath();
        ctx.roundRect(x, r * ROW_HEIGHT + (ROW_HEIGHT - BAR_HEIGHT) / 2, drawn, BAR_HEIGHT, Math.min(2, drawn / 2));
        ctx.fill();
      }
      x += width;
    }
    ctx.globalAlpha = 1;

    ctx.font = mono(tokens, TEXT_TICK);
    ctx.textAlign = "left";
    ctx.fillStyle = tokens.muted;
    ctx.fillText(row.endNote, input.gutter + track + 10, middle);
  });

  const selected = input.selected
    ? segments.find((segment) => segment.row === input.selected?.row && segment.series === input.selected?.series) ?? null
    : null;
  if (selected && selected.w > 0) ring(ctx, ringBox(selected), tokens, 1, true, 2);
  if (active && active.w > 0) ring(ctx, ringBox(active), tokens, strength, keyboard, 2);
}

/** The ring hugs the drawn segment, not its gap, and never collapses on a sliver. */
function ringBox(segment: StackSegment): Mark {
  const width = Math.max(segment.w - GAP, 3);
  return { key: segment.key, x: segment.x, y: segment.y, w: width, h: segment.h };
}

export function stackedSpec(input: StackedInput): PlotSpec<StackedScene, StackSegment> {
  return {
    height: () => Math.max(1, input.rows.length) * ROW_HEIGHT + AXIS_HEIGHT,
    layout: (size) => layout(input, size),
    paint,
    marks: (scene) => scene.segments.filter((segment) => segment.fraction > 0),
    targets: (scene) => {
      const out = new Float64Array(scene.segments.length);
      scene.segments.forEach((segment, index) => {
        out[index] = segment.fraction;
      });
      return out;
    },
    // The whole row band is the target, so a thin segment is hit by aiming
    // at its x anywhere in the row, not at its few painted pixels.
    hitTest: (scene, x, y) => {
      const row = Math.floor(y / ROW_HEIGHT);
      if (row < 0 || row >= scene.input.rows.length) return null;
      for (const segment of scene.segments) {
        if (segment.row === row && segment.fraction > 0 && x >= segment.x && x < segment.x + segment.w) return segment;
      }
      return null;
    },
  };
}
