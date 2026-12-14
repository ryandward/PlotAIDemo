/**
 * Colour math for the canvas plots.
 *
 * The design tokens are CSS: `oklch()`, relative colours, `color-mix()`. A
 * plot needs numbers, to interpolate a ramp and to decide whether a label on
 * a fill should be light or dark. `resolveColor` gets them by letting the
 * browser do the resolving, so any syntax CSS accepts works here.
 */

export type Rgb = readonly [number, number, number];

let probe: HTMLSpanElement | null = null;
let sampler: CanvasRenderingContext2D | null = null;

/** The browser's own absolute form of a colour: `var()` and relative syntax resolved. */
function absolute(css: string): string {
  if (!probe) {
    probe = document.createElement("span");
    probe.style.display = "none";
    document.body.appendChild(probe);
  }
  probe.style.color = "";
  probe.style.color = css;
  return getComputedStyle(probe).color;
}

/**
 * Resolve any CSS colour to sRGB bytes.
 *
 * Two steps, because neither is enough alone. A probe element resolves
 * `var()` and relative-colour syntax to an absolute colour, which a canvas
 * `fillStyle` might not parse on its own; a 1x1 canvas then converts whatever
 * notation that came back in (`oklch()`, `color(srgb ...)`) to bytes.
 *
 * A translucent colour has to be told what it sits on. The seam tokens are
 * mixed toward transparent so they work on any surface, and sampling one
 * over nothing would lose its strength: pass the surface as `over` and the
 * result is what the eye would see there.
 */
export function resolveColor(css: string, over?: string): Rgb {
  if (!sampler) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    sampler = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!sampler) return [0, 0, 0];

  sampler.clearRect(0, 0, 1, 1);
  if (over) {
    sampler.fillStyle = absolute(over);
    sampler.fillRect(0, 0, 1, 1);
  }
  sampler.fillStyle = absolute(css);
  sampler.fillRect(0, 0, 1, 1);
  const [r, g, b] = sampler.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

export function rgbCss([r, g, b]: Rgb, alpha = 1): string {
  return alpha >= 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
}

// ── OKLab ───────────────────────────────────────────────────────────

type Lab = readonly [number, number, number];

function toLinear(byte: number): number {
  const c = byte / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function toByte(linear: number): number {
  const c = linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

function rgbToOklab([r8, g8, b8]: Rgb): Lab {
  const r = toLinear(r8);
  const g = toLinear(g8);
  const b = toLinear(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** OKLab lightness of a colour, 0 (black) to 1 (white). */
export function lightness(rgb: Rgb): number {
  return rgbToOklab(rgb)[0];
}

// ── Ramps ───────────────────────────────────────────────────────────

const RAMP_STEPS = 256;

/**
 * A lookup table of CSS colours across evenly spaced stops, interpolated in
 * OKLab so equal steps in the data read as equal steps in the colour.
 *
 * Built once per theme: a heatmap fills thousands of cells a frame, and an
 * array index is the whole per-cell cost.
 */
export interface Ramp {
  css: readonly string[];
  /** OKLab lightness per step, for choosing a label colour over the fill. */
  lightness: readonly number[];
}

export function buildRamp(stops: readonly Rgb[]): Ramp {
  const labs = stops.map(rgbToOklab);
  const css: string[] = [];
  const light: number[] = [];
  const spans = labs.length - 1;
  for (let i = 0; i < RAMP_STEPS; i++) {
    const position = (i / (RAMP_STEPS - 1)) * spans;
    const index = Math.min(spans - 1, Math.floor(position));
    const t = position - index;
    const from = labs[index];
    const to = labs[index + 1];
    const lab: Lab = [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t,
      from[2] + (to[2] - from[2]) * t,
    ];
    css.push(rgbCss(oklabToRgb(lab)));
    light.push(lab[0]);
  }
  return { css, lightness: light };
}

function rampIndex(t: number): number {
  if (!(t > 0)) return 0;
  if (t >= 1) return RAMP_STEPS - 1;
  return Math.round(t * (RAMP_STEPS - 1));
}

/** The colour at `t` in 0..1. Out-of-range and NaN clamp to the ends. */
export function rampAt(ramp: Ramp, t: number): string {
  return ramp.css[rampIndex(t)];
}

/** OKLab lightness of the ramp at `t`. */
export function rampLightness(ramp: Ramp, t: number): number {
  return ramp.lightness[rampIndex(t)];
}
