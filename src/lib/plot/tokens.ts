/**
 * The design tokens, as a canvas can use them.
 *
 * CSS owns every colour (styles/tokens.css). A canvas cannot read the
 * cascade while it paints, so this module reads the tokens once per theme
 * into a typed object and hands the same object to every plot. When the
 * theme attribute changes the cache is dropped and subscribers repaint: one
 * toggle relights the DOM and the canvases together.
 */

import { currentTheme, subscribeTheme, type Theme } from "../useTheme";
import { buildRamp, resolveColor, rgbCss, type Ramp } from "./color";

export const STATE_COUNT = 13;

export interface PlotTokens {
  theme: Theme;

  text: string;
  muted: string;
  faint: string;

  border: string;
  borderStrong: string;
  raised: string;
  sunken: string;

  interactive: string;
  /** The one hue a single-series mark is drawn in. */
  data: string;
  dataHover: string;
  /** An achromatic reference layer behind the data. */
  ghost: string;
  /** Annotation marks: gene bodies, enhancer spans. */
  feature: string;
  featureSecondary: string;

  /** The diverging poles at full strength. */
  up: string;
  down: string;

  /** Magnitude: one hue, near-zero receding into the surface. */
  seq: Ramp;
  /** Polarity: index 0 is fully negative, the middle is neutral. */
  div: Ramp;
  /** Chromatin state colours, indexed by state number (1..13). */
  states: readonly string[];

  /** Label inks for text set inside a fill, by the fill's lightness. */
  inkOnLight: string;
  inkOnDark: string;

  fontSans: string;
  fontMono: string;

  /** Alpha for marks pushed back while another is isolated or hovered. */
  alphaContext: number;
}

const SEQ_STOPS = ["--viz-seq-0", "--viz-seq-1", "--viz-seq-2", "--viz-seq-3", "--viz-seq-4", "--viz-seq-5"];
const DIV_STOPS = ["--viz-div-neg-2", "--viz-div-neg-1", "--viz-div-zero", "--viz-div-pos-1", "--viz-div-pos-2"];

let cache: PlotTokens | null = null;

function read(): PlotTokens {
  const style = getComputedStyle(document.documentElement);
  const raw = (name: string) => style.getPropertyValue(name).trim();
  const color = (name: string) => rgbCss(resolveColor(raw(name)));
  const surface = raw("--color-surface-raised");
  const over = (name: string) => rgbCss(resolveColor(raw(name), surface));
  const alpha = (name: string, fallback: number) => {
    const value = parseFloat(raw(name));
    return Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
  };

  const states: string[] = [""];
  for (let i = 1; i <= STATE_COUNT; i++) states.push(color(`--viz-state-${i}`));

  return {
    theme: currentTheme(),
    text: color("--color-text"),
    muted: color("--color-text-muted"),
    faint: color("--color-text-faint"),
    // The seams are translucent by design, so they are resolved over the
    // surface a plot sits on.
    border: over("--color-border"),
    borderStrong: over("--color-border-strong"),
    raised: color("--color-surface-raised"),
    sunken: color("--color-surface-sunken"),
    interactive: color("--color-interactive"),
    data: color("--color-data"),
    dataHover: color("--color-data-hover"),
    ghost: color("--color-data-ghost"),
    feature: color("--color-feature-primary"),
    featureSecondary: color("--color-feature-secondary"),
    up: color("--viz-div-pos-2"),
    down: color("--viz-div-neg-2"),
    seq: buildRamp(SEQ_STOPS.map((name) => resolveColor(raw(name)))),
    div: buildRamp(DIV_STOPS.map((name) => resolveColor(raw(name)))),
    states,
    inkOnLight: color("--base-950"),
    inkOnDark: color("--base-50"),
    fontSans: raw("--font-sans"),
    fontMono: raw("--font-mono"),
    alphaContext: alpha("--data-alpha-context", 0.2),
  };
}

export function getPlotTokens(): PlotTokens {
  if (!cache) cache = read();
  return cache;
}

const listeners = new Set<() => void>();
let unsubscribeTheme: (() => void) | null = null;

/** Notifies when the tokens change (a theme switch). Returns the unsubscribe. */
export function subscribePlotTokens(listener: () => void): () => void {
  listeners.add(listener);
  if (!unsubscribeTheme) {
    unsubscribeTheme = subscribeTheme(() => {
      cache = null;
      for (const fn of listeners) fn();
    });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && unsubscribeTheme) {
      unsubscribeTheme();
      unsubscribeTheme = null;
    }
  };
}
