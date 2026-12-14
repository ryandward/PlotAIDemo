/**
 * Small multiples of columns: one panel per series, the same categories
 * across every panel, on one shared scale.
 *
 * Five histone marks across eleven tissues are 55 values that are not one
 * series. Stacking or grouping them would need five colours to say what five
 * panel titles say better, so each mark gets its own panel and every bar is
 * the same hue. The panels share an x position per tissue, which is what
 * makes the hover useful: pointing at a tissue lights it in every panel and
 * the tooltip reads all five marks at once.
 */

import type { Mark, PaintContext, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import { BAR_MAX, TEXT_LABEL, TEXT_TICK, barUp, fitText, hairline, mono, ring, sans } from "./draw";

export interface Panel {
  key: string;
  /** The panel's name, set large in its gutter: "H3K4me3". */
  label: string;
  /** What the series is, set small under the name. */
  sublabel: string;
  /** One value per category, in category order. */
  values: readonly number[];
}

export interface Category {
  key: string;
  /** The full name, used when it fits under its column. */
  label: string;
  /** The short form used when it does not. */
  short: string;
}

export interface MultiplesInput {
  panels: readonly Panel[];
  categories: readonly Category[];
  /** Formats a value for the label over a panel's tallest bar. */
  format: (value: number) => string;
  gutter: number;
  /** The cell that stays marked after a click. */
  selected?: { panel: number; category: number } | null;
}

export interface MultiplesCell extends Mark {
  panel: number;
  category: number;
}

interface MultiplesScene {
  input: MultiplesInput;
  cells: MultiplesCell[];
  colW: number;
  barW: number;
  max: number;
  /** Height available to a full-length bar. */
  rise: number;
}

const PANEL_HEIGHT = 84;
/** Room above the tallest bar for its value label. */
const HEADROOM = 20;
const AXIS_HEIGHT = 40;

function layout(input: MultiplesInput, size: PlotSize): MultiplesScene {
  const columns = Math.max(1, input.categories.length);
  const colW = Math.max(0, size.width - input.gutter) / columns;
  let max = 0;
  for (const panel of input.panels) for (const value of panel.values) max = Math.max(max, value);

  const cells: MultiplesCell[] = [];
  input.panels.forEach((_, panel) => {
    for (let category = 0; category < input.categories.length; category++) {
      cells.push({
        key: `${panel}:${category}`,
        panel,
        category,
        x: input.gutter + category * colW,
        y: panel * PANEL_HEIGHT,
        w: colW,
        h: PANEL_HEIGHT,
      });
    }
  });

  return {
    input,
    cells,
    colW,
    barW: Math.min(BAR_MAX, colW * 0.6),
    max: max || 1,
    rise: PANEL_HEIGHT - HEADROOM,
  };
}

/** A category label that fits its column: the name, the name on two lines, or the short form. */
function axisLines(ctx: CanvasRenderingContext2D, category: Category, width: number): string[] {
  if (ctx.measureText(category.label).width <= width) return [category.label];
  const words = category.label.split(" ");
  if (words.length === 2 && words.every((word) => ctx.measureText(word).width <= width)) return words;
  return [category.short];
}

function paint({ ctx, size, scene, tokens, values, wash, activeKey, keyboard }: PaintContext<MultiplesScene>): void {
  const { input, cells, colW, barW, rise } = scene;
  const columns = input.categories.length;
  const active = activeKey ? cells.find((cell) => cell.key === activeKey) ?? null : null;
  const strength = active ? wash(active.key) : 0;

  // The linked highlight: a wash down the hovered category, through every panel.
  if (active && strength > 0) {
    ctx.save();
    ctx.globalAlpha = 0.06 * strength;
    ctx.fillStyle = tokens.text;
    ctx.fillRect(active.x, 0, colW, input.panels.length * PANEL_HEIGHT);
    ctx.restore();
  }

  input.panels.forEach((panel, p) => {
    const top = p * PANEL_HEIGHT;
    const baseline = top + PANEL_HEIGHT;

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.font = sans(tokens, TEXT_LABEL + 1);
    ctx.fillStyle = tokens.text;
    ctx.fillText(panel.label, 0, baseline - 26);
    ctx.font = sans(tokens, TEXT_TICK);
    ctx.fillStyle = tokens.muted;
    ctx.fillText(fitText(ctx, panel.sublabel, input.gutter - 12), 0, baseline - 10);

    hairline(ctx, input.gutter, baseline - 0.5, size.width, baseline - 0.5, tokens.border);

    let tallest = 0;
    for (let c = 1; c < columns; c++) if (panel.values[c] > panel.values[tallest]) tallest = c;

    for (let c = 0; c < columns; c++) {
      const height = values[p * columns + c] * rise;
      const x = input.gutter + c * colW + (colW - barW) / 2;
      const inActiveColumn = active !== null && active.category === c;
      const isSelected = input.selected?.panel === p && input.selected.category === c;
      ctx.fillStyle = isSelected ? tokens.interactive : inActiveColumn ? tokens.dataHover : tokens.data;
      barUp(ctx, x, baseline - 1, barW, height);

      // One direct label per panel, on its extreme. The hovered column
      // labels itself too; the tooltip and the table carry the rest.
      if (c === tallest || inActiveColumn) {
        ctx.font = mono(tokens, TEXT_TICK);
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = inActiveColumn ? tokens.text : tokens.muted;
        ctx.fillText(input.format(panel.values[c]), x + barW / 2, baseline - height - 6);
      }
    }
  });

  // The shared category axis, once, under the last panel.
  const axisTop = input.panels.length * PANEL_HEIGHT + 8;
  ctx.font = sans(tokens, TEXT_TICK);
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  input.categories.forEach((category, c) => {
    ctx.fillStyle = active !== null && active.category === c ? tokens.text : tokens.muted;
    const lines = axisLines(ctx, category, colW - 6);
    lines.forEach((line, index) => {
      ctx.fillText(line, input.gutter + c * colW + colW / 2, axisTop + index * (TEXT_TICK + 3));
    });
  });

  if (active && keyboard) {
    const height = values[active.panel * columns + active.category] * rise;
    const x = active.x + (colW - barW) / 2;
    const baseline = (active.panel + 1) * PANEL_HEIGHT;
    ring(ctx, { key: active.key, x: x - 2, y: baseline - height - 3, w: barW + 4, h: height + 4 }, tokens, strength, true);
  }
}

export function multiplesSpec(input: MultiplesInput): PlotSpec<MultiplesScene, MultiplesCell> {
  return {
    height: () => Math.max(1, input.panels.length) * PANEL_HEIGHT + AXIS_HEIGHT,
    layout: (size) => layout(input, size),
    paint,
    marks: (scene) => scene.cells,
    targets: (scene) => {
      const columns = scene.input.categories.length;
      const out = new Float64Array(scene.input.panels.length * columns);
      scene.input.panels.forEach((panel, p) => {
        for (let c = 0; c < columns; c++) out[p * columns + c] = (panel.values[c] ?? 0) / scene.max;
      });
      return out;
    },
  };
}
