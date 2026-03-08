/**
 * Canvas rendering utilities for epigenomic visualizations.
 *
 * Color science: HSL interpolation for canvas compatibility.
 * Noise: Mulberry32 PRNG for deterministic ChIP-seq peak shapes.
 * Hash: FNV-1a + Murmur3 finalizer for tissue-label → hue mapping.
 */

/* ── Sequential heatmap scale ── */

export function heatmapColor(t: number): string {
  const c = Math.max(0, Math.min(1, t));
  // Data-driven blue: pale steel → saturated blue → deep navy
  const h = 220 + c * 15;
  const s = 20 + c * 55;
  const l = 95 - c * 65;
  return `hsl(${h}, ${s}%, ${l}%)`;
}

export function heatmapTextColor(t: number): string {
  return t > 0.45 ? "hsl(220, 20%, 95%)" : "hsl(235, 30%, 25%)";
}

/* ── Seeded PRNG (Mulberry32) ── */

export function mulberry32(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── ChIP-seq signal generator ── */

export function generateSignal(
  length: number,
  seed: number,
  peakDensity = 0.02,
  maxHeight = 1.0,
): Float32Array {
  const rng = mulberry32(seed);
  const signal = new Float32Array(length);

  // Baseline noise
  for (let i = 0; i < length; i++) {
    signal[i] = rng() * 0.04;
  }

  // Gaussian peaks with sharp rise, gradual decay
  const numPeaks = Math.floor(length * peakDensity);
  for (let p = 0; p < numPeaks; p++) {
    const center = Math.floor(rng() * length);
    const width = 8 + Math.floor(rng() * 30);
    const height = 0.25 + rng() * (maxHeight - 0.25);

    for (let i = -width * 3; i <= width * 3; i++) {
      const idx = center + i;
      if (idx >= 0 && idx < length) {
        const dist = Math.abs(i) / width;
        signal[idx] = Math.min(1, signal[idx] + height * Math.exp(-dist * dist * 2));
      }
    }
  }

  return signal;
}

/* ── Hash-based color (FNV-1a + Murmur3 finalizer) ── */

export function hashHue(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) / 0xffffffff) * 360;
}

export function tissueColor(label: string) {
  const hue = hashHue(label);
  return {
    bg: `hsl(${hue}, 25%, 92%)`,
    text: `hsl(${hue}, 40%, 30%)`,
    accent: `hsl(${hue}, 50%, 55%)`,
  };
}

/* ── Retina-safe canvas setup ── */

export function setupCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);
  return ctx;
}

/* ── Chromatin state colors (ChromHMM convention, HSL) ── */

export const STATE_COLORS: Record<number, string> = {
  1: "hsl(0, 80%, 50%)",      // Active TSS — red
  2: "hsl(15, 75%, 55%)",     // Flanking TSS — orange-red
  3: "hsl(45, 85%, 50%)",     // Strong Enhancer — gold
  4: "hsl(50, 60%, 65%)",     // Weak Enhancer — pale gold
  5: "hsl(80, 55%, 50%)",     // Enhancer/Gene — yellow-green
  6: "hsl(140, 65%, 40%)",    // Txn Elongation — green
  7: "hsl(140, 35%, 60%)",    // Weak Txn — pale green
  8: "hsl(195, 70%, 50%)",    // Insulator — cyan
  9: "hsl(270, 35%, 45%)",    // Heterochromatin — muted purple
  10: "hsl(330, 55%, 55%)",   // Bivalent TSS — magenta
  11: "hsl(340, 40%, 65%)",   // Bivalent Enhancer — pale magenta
  12: "hsl(260, 50%, 40%)",   // Polycomb Repressed — deep purple
  13: "hsl(40, 8%, 88%)",     // Quiescent — warm grey
  14: "hsl(200, 25%, 50%)",   // ZNF/Repeats — slate
  15: "hsl(40, 10%, 82%)",    // Low Signal — light grey
};
