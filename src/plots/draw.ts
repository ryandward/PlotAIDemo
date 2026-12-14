/**
 * Canvas drawing helpers shared by the plots.
 *
 * These encode the mark specs once so every plot draws the same way: text in
 * the app's faces at the app's sizes, a 2px surface gap between touching
 * fills, a ring for the active mark that is separated from it by the surface.
 */

import type { Mark } from "../lib/plot/PlotView";
import type { PlotTokens } from "../lib/plot/tokens";

/** Type sizes in CSS pixels, matching --text-fine and one step under it. */
export const TEXT_LABEL = 12;
export const TEXT_TICK = 11;

/** The surface-coloured gap between two fills that touch. */
export const GAP = 2;
/** The rounded data-end of a bar. The end on the baseline stays square. */
export const BAR_RADIUS = 4;
/** No bar is thicker than this: the rest of its band is air. */
export const BAR_MAX = 24;

/** Marund ships a single 500 cut, so that is the weight canvas text asks for. */
export function sans(tokens: PlotTokens, size: number): string {
  return `500 ${size}px ${tokens.fontSans}`;
}

export function mono(tokens: PlotTokens, size: number): string {
  return `400 ${size}px ${tokens.fontMono}`;
}

/**
 * Shorten text to fit a width, ending in an ellipsis. Measured, not guessed:
 * a label is never clipped by the edge of its own slot.
 */
export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = "…";
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low === 0 ? "" : text.slice(0, low).trimEnd() + ellipsis;
}

/**
 * The ring around the active mark: a 2px line in the text colour, with the
 * surface showing between it and the fill so it reads on any colour.
 * `strength` is the hover wash, 0 to 1. Keyboard focus draws it in the
 * interactive colour, the same signal a focused control gives.
 */
export function ring(
  ctx: CanvasRenderingContext2D,
  mark: Mark,
  tokens: PlotTokens,
  strength: number,
  keyboard: boolean,
  radius = 3,
): void {
  if (strength <= 0) return;
  ctx.save();
  ctx.globalAlpha = strength;
  ctx.lineWidth = 2;
  ctx.strokeStyle = tokens.raised;
  ctx.beginPath();
  ctx.roundRect(mark.x + 1, mark.y + 1, mark.w - 2, mark.h - 2, radius);
  ctx.stroke();
  ctx.strokeStyle = keyboard ? tokens.interactive : tokens.text;
  ctx.beginPath();
  ctx.roundRect(mark.x - 1, mark.y - 1, mark.w + 2, mark.h + 2, radius + 1);
  ctx.stroke();
  ctx.restore();
}

/** A horizontal bar growing right from a baseline: square at the base, rounded at the data end. */
export function barRight(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number): void {
  if (width <= 0) return;
  const radius = Math.min(BAR_RADIUS, width, height / 2);
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, [0, radius, radius, 0]);
  ctx.fill();
}

/** A vertical bar growing up from a baseline. */
export function barUp(ctx: CanvasRenderingContext2D, x: number, baseline: number, width: number, height: number): void {
  if (height <= 0) return;
  const radius = Math.min(BAR_RADIUS, height, width / 2);
  ctx.beginPath();
  ctx.roundRect(x, baseline - height, width, height, [radius, radius, 0, 0]);
  ctx.fill();
}

/** A hairline, snapped to the pixel grid so it stays one crisp pixel wide. */
export function hairline(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (x1 === x2) {
    const x = Math.round(x1) + 0.5;
    ctx.moveTo(x, y1);
    ctx.lineTo(x, y2);
  } else {
    const y = Math.round(y1) + 0.5;
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
  }
  ctx.stroke();
  ctx.restore();
}

let measureContext: CanvasRenderingContext2D | null = null;

/**
 * Measures text outside a paint, for layouts that place labels by width.
 * A layout stays a pure function of its inputs by taking the measurer as
 * one of them.
 */
export function textMeasurer(font: string): (text: string) => number {
  if (!measureContext) measureContext = document.createElement("canvas").getContext("2d");
  const ctx = measureContext;
  if (!ctx) return (text) => text.length * 6;
  return (text) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
}
