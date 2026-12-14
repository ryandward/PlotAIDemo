/**
 * Ranked horizontal bars: one named row each, all growing from one baseline.
 *
 * The form for comparing parts with each other. Every bar is the same hue:
 * the categories have no order of their own, so colouring by value would
 * only repeat what the length already says. A row can carry a reference
 * total behind its bar, drawn as a recessive ghost.
 */

import type { Mark, PaintContext, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import { BAR_MAX, TEXT_LABEL, TEXT_TICK, barRight, fitText, mono, ring, sans } from "./draw";

export interface BarRow {
  key: string;
  label: string;
  value: number;
  /** A larger reference the value is part of, drawn behind the bar. */
  total?: number;
  /** The one number printed at the bar's tip. */
  endLabel: string;
}

export interface BarsInput {
  rows: readonly BarRow[];
  /** Width of the label gutter, in CSS pixels. */
  gutter: number;
  /** The row that stays emphasized after a click; the rest recede. */
  selectedKey?: string | null;
}

interface BarMark extends Mark {
  row: BarRow;
  index: number;
}

interface BarsScene {
  input: BarsInput;
  marks: BarMark[];
  max: number;
  /** The width a full-length bar gets. */
  track: number;
  thickness: number;
}

const ROW_HEIGHT = 32;
/** Room after the longest bar for its end label. */
const END_ROOM = 64;

function layout(input: BarsInput, size: PlotSize): BarsScene {
  let max = 0;
  for (const row of input.rows) max = Math.max(max, row.value, row.total ?? 0);
  const track = Math.max(0, size.width - input.gutter - END_ROOM);
  const marks = input.rows.map((row, index) => ({
    key: row.key,
    row,
    index,
    x: 0,
    y: index * ROW_HEIGHT,
    w: size.width,
    h: ROW_HEIGHT,
  }));
  return { input, marks, max: max || 1, track, thickness: Math.min(BAR_MAX, ROW_HEIGHT - 14) };
}

function paint({ ctx, scene, tokens, values, wash, activeKey, keyboard }: PaintContext<BarsScene>): void {
  const { input, marks, track, thickness } = scene;
  const selected = input.selectedKey ?? null;

  for (const mark of marks) {
    const { row, index } = mark;
    const top = mark.y + (ROW_HEIGHT - thickness) / 2;
    const middle = mark.y + ROW_HEIGHT / 2;
    const active = mark.key === activeKey;
    const receded = selected !== null && selected !== mark.key;

    ctx.globalAlpha = receded && !active ? tokens.alphaContext * 2.5 : 1;

    ctx.font = sans(tokens, TEXT_LABEL);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillStyle = active || selected === mark.key ? tokens.text : tokens.muted;
    ctx.fillText(fitText(ctx, row.label, input.gutter - 12), input.gutter - 12, middle);

    const totalWidth = values[index * 2 + 1] * track;
    if (row.total !== undefined && totalWidth > 0) {
      ctx.save();
      ctx.globalAlpha *= tokens.alphaContext;
      ctx.fillStyle = tokens.ghost;
      barRight(ctx, input.gutter, top, totalWidth, thickness);
      ctx.restore();
    }

    const width = values[index * 2] * track;
    ctx.fillStyle = active ? tokens.dataHover : tokens.data;
    barRight(ctx, input.gutter, top, width, thickness);

    ctx.font = mono(tokens, TEXT_TICK);
    ctx.textAlign = "left";
    ctx.fillStyle = tokens.text;
    ctx.fillText(row.endLabel, input.gutter + Math.max(width, totalWidth) + 8, middle);
    ctx.globalAlpha = 1;

    if (active && keyboard) {
      ring(ctx, { key: mark.key, x: input.gutter - 2, y: top - 2, w: Math.max(width, totalWidth) + 4, h: thickness + 4 }, tokens, wash(mark.key), true);
    }
  }
}

export function barsSpec(input: BarsInput): PlotSpec<BarsScene, BarMark> {
  return {
    height: () => Math.max(1, input.rows.length) * ROW_HEIGHT,
    layout: (size) => layout(input, size),
    paint,
    marks: (scene) => scene.marks,
    // Two sprung values per row: the bar, then its reference total.
    targets: (scene) => {
      const out = new Float64Array(scene.marks.length * 2);
      scene.marks.forEach((mark, index) => {
        out[index * 2] = mark.row.value / scene.max;
        out[index * 2 + 1] = (mark.row.total ?? 0) / scene.max;
      });
      return out;
    },
  };
}

export type { BarMark };
