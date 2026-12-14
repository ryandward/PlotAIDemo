/**
 * Matrix: a grid of cells coloured on a ramp. The heatmap.
 *
 * Rows are labelled in a gutter on the left; columns are labelled by a DOM
 * header above the canvas (components/plot/MatrixHeader), which lays itself
 * out from the same three numbers this does: gutter, column count and the
 * cell-width cap. Both sides derive geometry from those, so they agree
 * without either measuring the other.
 */

import { rampAt } from "../lib/plot/color";
import type { Mark, PaintContext, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import type { PlotTokens } from "../lib/plot/tokens";
import { GAP, TEXT_TICK, fitText, mono, ring } from "./draw";

export interface MatrixCell extends Mark {
  row: number;
  col: number;
}

export interface MatrixInput {
  rowLabels: readonly string[];
  cols: number;
  /** Row-major, one per cell, already normalized to 0..1 on the ramp. */
  values: ArrayLike<number>;
  ramp: "seq" | "div";
  /** Width of the row-label gutter, in CSS pixels. */
  gutter: number;
  /** Room on the right for the last angled column label. */
  padRight: number;
  /** Row height in CSS pixels, or "square" to match the column width. */
  rowHeight: number | "square";
  /** Caps the column width, so a small matrix does not stretch into bars. */
  cellMax?: number;
  /** Cells for which this returns false are not drawn and cannot be hit. */
  mask?: (row: number, col: number) => boolean;
  /** The cell that stays ringed after a click. */
  selected?: { row: number; col: number } | null;
}

interface MatrixScene {
  input: MatrixInput;
  cells: MatrixCell[];
  cellW: number;
  cellH: number;
  rows: number;
}

/** Column width for a plot of this width. MatrixHeader computes the same thing in CSS. */
export function matrixCellWidth(width: number, input: Pick<MatrixInput, "gutter" | "padRight" | "cols" | "cellMax">): number {
  const free = Math.max(0, width - input.gutter - input.padRight);
  const natural = free / Math.max(1, input.cols);
  return input.cellMax ? Math.min(natural, input.cellMax) : natural;
}

function layout(input: MatrixInput, size: PlotSize): MatrixScene {
  const rows = input.rowLabels.length;
  const cellW = matrixCellWidth(size.width, input);
  const cellH = input.rowHeight === "square" ? cellW : input.rowHeight;
  const cells: MatrixCell[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < input.cols; col++) {
      if (input.mask && !input.mask(row, col)) continue;
      cells.push({
        key: `${row}:${col}`,
        row,
        col,
        x: input.gutter + col * cellW,
        y: row * cellH,
        w: cellW,
        h: cellH,
      });
    }
  }
  return { input, cells, cellW, cellH, rows };
}

function paint({ ctx, scene, tokens, values, wash, activeKey, keyboard }: PaintContext<MatrixScene>): void {
  const { input, cells, cellH } = scene;
  const ramp = input.ramp === "seq" ? tokens.seq : tokens.div;
  const inset = GAP / 2;
  const radius = Math.min(3, cellH / 4);

  let activeRow = -1;
  let activeCell: MatrixCell | null = null;
  let selectedCell: MatrixCell | null = null;

  for (const cell of cells) {
    const t = values[cell.row * input.cols + cell.col];
    ctx.fillStyle = rampAt(ramp, t);
    ctx.beginPath();
    ctx.roundRect(cell.x + inset, cell.y + inset, cell.w - GAP, cell.h - GAP, radius);
    ctx.fill();
    if (cell.key === activeKey) {
      activeCell = cell;
      activeRow = cell.row;
    }
    if (input.selected && input.selected.row === cell.row && input.selected.col === cell.col) selectedCell = cell;
  }

  // Row labels. A label needs about its own height to be read, so when the
  // rows are packed tighter than that only the active row names itself.
  ctx.font = mono(tokens, TEXT_TICK);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  const legible = cellH >= TEXT_TICK + 2;
  const labelWidth = input.gutter - 8;
  for (let row = 0; row < scene.rows; row++) {
    const isActive = row === activeRow;
    if (!legible && !isActive) continue;
    ctx.fillStyle = isActive ? tokens.text : tokens.muted;
    ctx.fillText(fitText(ctx, input.rowLabels[row], labelWidth), input.gutter - 8, row * cellH + cellH / 2);
  }

  if (selectedCell) ringCell(ctx, selectedCell, tokens, 1, true, radius);
  if (activeCell) ringCell(ctx, activeCell, tokens, wash(activeCell.key), keyboard, radius);
}

function ringCell(
  ctx: CanvasRenderingContext2D,
  cell: MatrixCell,
  tokens: PlotTokens,
  strength: number,
  accent: boolean,
  radius: number,
): void {
  const inset = GAP / 2;
  ring(ctx, { key: cell.key, x: cell.x + inset, y: cell.y + inset, w: cell.w - GAP, h: cell.h - GAP }, tokens, strength, accent, radius);
}

export function matrixSpec(input: MatrixInput): PlotSpec<MatrixScene, MatrixCell> {
  return {
    height: (width) => {
      const rows = Math.max(1, input.rowLabels.length);
      const cellH = input.rowHeight === "square" ? matrixCellWidth(width, input) : input.rowHeight;
      return rows * cellH;
    },
    layout: (size) => layout(input, size),
    paint,
    marks: (scene) => scene.cells,
    targets: () => input.values,
    // O(1): a heatmap can hold a few thousand cells and the pointer moves a lot.
    hitTest: (scene, x, y) => {
      const col = Math.floor((x - scene.input.gutter) / scene.cellW);
      const row = Math.floor(y / scene.cellH);
      if (col < 0 || col >= scene.input.cols || row < 0 || row >= scene.rows) return null;
      if (scene.input.mask && !scene.input.mask(row, col)) return null;
      return {
        key: `${row}:${col}`,
        row,
        col,
        x: scene.input.gutter + col * scene.cellW,
        y: row * scene.cellH,
        w: scene.cellW,
        h: scene.cellH,
      };
    },
  };
}
