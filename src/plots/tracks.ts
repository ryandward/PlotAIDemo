/**
 * Tracks: a genomic window drawn as stacked rows on one base-pair axis.
 *
 * A ruler, a gene row, one chromatin-state row per tissue with that tissue's
 * super-enhancers marked above it, and a methylation row. Every row shares
 * the x scale, so reading down a column is reading one stretch of genome
 * through every tissue.
 *
 * The geometry is a pure function of the window and the plot width. Panning
 * and zooming only change the window, so they are a relayout and nothing
 * more: no row here keeps state between frames.
 */

import type { Mark, PaintContext, PlotGestures, PlotSize, PlotSpec } from "../lib/plot/PlotView";
import { formatPosition, genomicTicks } from "../lib/plot/scale";
import { TEXT_LABEL, TEXT_TICK, fitText, hairline, mono, ring, sans } from "./draw";

export interface GenomicWindow {
  start: number;
  end: number;
}

export interface Segment {
  /** Index into `tissues`. */
  tissue: number;
  start: number;
  end: number;
  state: number;
}

export interface GeneModel {
  id: string;
  name: string;
  start: number;
  end: number;
  strand: string;
  biotype: string;
}

export interface Enhancer {
  tissue: number;
  start: number;
  end: number;
}

export interface MethylatedRegion {
  /** "common" is a CMR; the other two are tissue-specific DMRs, by direction. */
  kind: "common" | "hypo" | "hyper";
  start: number;
  end: number;
}

export interface TracksInput {
  window: GenomicWindow;
  tissues: readonly string[];
  segments: readonly Segment[];
  genes: readonly GeneModel[];
  enhancers: readonly Enhancer[];
  methylation: readonly MethylatedRegion[];
  /** The gene the window was opened on. It is drawn in the interactive colour. */
  focusGeneId: string | null;
  /** A chromatin state that keeps its colour while the others recede. */
  isolatedState: number | null;
  /** The state every unmarked stretch is in. It is the row's background. */
  backgroundState: number;
  gutter: number;
  gestures: PlotGestures;
}

export type TrackMark =
  // `clipped` marks an unmarked stretch that runs past the loaded data, so
  // its true extent is not known.
  | (Mark & { kind: "segment"; segment: Segment; clipped?: boolean })
  | (Mark & { kind: "gene"; gene: GeneModel })
  | (Mark & { kind: "enhancer"; enhancer: Enhancer })
  | (Mark & { kind: "methylation"; region: MethylatedRegion });

interface PlacedGene {
  gene: GeneModel;
  lane: number;
  x1: number;
  x2: number;
  label: string;
  /** Where the name starts: clear of the transcription-start tick. */
  labelX: number;
}

interface TracksScene {
  input: TracksInput;
  marks: TrackMark[];
  placedGenes: PlacedGene[];
  ticks: number[];
  plotLeft: number;
  plotWidth: number;
  /** Maps a base-pair position to an x in CSS pixels. */
  x: (position: number) => number;
}

const RULER_HEIGHT = 28;
const GENE_LANES = 3;
const GENE_LANE_HEIGHT = 22;
const GENE_BAR = 6;
/** How far the transcription-start tick reaches along the gene. */
const TSS_TICK = 5;
const TRACK_HEIGHT = 18;
/** The space above each tissue row, which holds its super-enhancer bar. */
const TRACK_GAP = 9;
const ENHANCER_BAR = 3;
const SECTION_GAP = 14;
const METHYLATION_HEIGHT = 18;
/** A thin mark is still given this much to aim at. */
const MIN_HIT = 6;

const GENES_TOP = RULER_HEIGHT;
const TISSUES_TOP = GENES_TOP + GENE_LANES * GENE_LANE_HEIGHT + SECTION_GAP;

function tissueTop(index: number): number {
  return TISSUES_TOP + index * (TRACK_HEIGHT + TRACK_GAP) + TRACK_GAP;
}

function methylationTop(tissueCount: number): number {
  return TISSUES_TOP + tissueCount * (TRACK_HEIGHT + TRACK_GAP) + SECTION_GAP;
}

export function tracksHeight(tissueCount: number): number {
  return methylationTop(tissueCount) + METHYLATION_HEIGHT + 4;
}

function layout(input: TracksInput, size: PlotSize, measure: (text: string) => number): TracksScene {
  const { window } = input;
  const span = Math.max(1, window.end - window.start);
  const plotLeft = input.gutter;
  const plotWidth = Math.max(1, size.width - plotLeft);
  const right = plotLeft + plotWidth;
  const x = (position: number) => plotLeft + ((position - window.start) / span) * plotWidth;
  const visible = (start: number, end: number) => end > window.start && start < window.end;
  /** A mark's box, clipped to the plot and never narrower than it can be hit. */
  const box = (start: number, end: number, y: number, h: number) => {
    const x1 = Math.max(plotLeft, x(start));
    const x2 = Math.min(right, x(end));
    const w = Math.max(MIN_HIT, x2 - x1);
    return { x: x1 - (w - (x2 - x1)) / 2, y, w, h };
  };

  const marks: TrackMark[] = [];

  // Genes: placed in the first lane where neither bar nor label collides.
  const laneEnds = new Array<number>(GENE_LANES).fill(-Infinity);
  const placedGenes: PlacedGene[] = [];
  const genes = input.genes.filter((gene) => visible(gene.start, gene.end)).sort((a, b) => a.start - b.start);
  for (const gene of genes) {
    const x1 = Math.max(plotLeft, x(gene.start));
    const x2 = Math.min(right, x(gene.end));
    const labelWidth = measure(gene.name);
    // The name sits above the bar, clear of the tick at the gene's 5' end.
    // A forward gene has its tick on the left, so the name starts after it.
    // A reverse gene has it on the right: the name starts at the left edge
    // when the bar is long enough to hold it, and past the tick when not.
    const forward = gene.strand !== "-";
    const labelX = forward ? x1 + TSS_TICK + 3 : x2 - x1 >= labelWidth + TSS_TICK + 3 ? x1 : x2 + 4;
    let lane = laneEnds.findIndex((end) => x1 >= end);
    let label = gene.name;
    if (lane < 0) {
      // No lane has room for the name. The gene is still drawn, unnamed, in
      // the lane that frees up first; its tooltip names it.
      lane = laneEnds.indexOf(Math.min(...laneEnds));
      label = "";
    }
    laneEnds[lane] = Math.max(x2, label ? labelX + labelWidth : x2) + 8;
    placedGenes.push({ gene, lane, x1, x2, label, labelX });
    const top = GENES_TOP + lane * GENE_LANE_HEIGHT;
    marks.push({ key: `gene:${gene.id}`, kind: "gene", gene, ...box(gene.start, gene.end, top, GENE_LANE_HEIGHT) });
  }

  for (const enhancer of input.enhancers) {
    if (!visible(enhancer.start, enhancer.end)) continue;
    const top = tissueTop(enhancer.tissue) - TRACK_GAP;
    marks.push({
      key: `enh:${enhancer.tissue}:${enhancer.start}`,
      kind: "enhancer",
      enhancer,
      ...box(enhancer.start, enhancer.end, top, TRACK_GAP),
    });
  }

  for (const segment of input.segments) {
    if (!visible(segment.start, segment.end)) continue;
    marks.push({
      key: `seg:${segment.tissue}:${segment.start}`,
      kind: "segment",
      segment,
      ...box(segment.start, segment.end, tissueTop(segment.tissue), TRACK_HEIGHT),
    });
  }

  const methylationY = methylationTop(input.tissues.length);
  for (const region of input.methylation) {
    if (!visible(region.start, region.end)) continue;
    marks.push({
      key: `meth:${region.kind}:${region.start}`,
      kind: "methylation",
      region,
      ...box(region.start, region.end, methylationY, METHYLATION_HEIGHT),
    });
  }

  return {
    input,
    marks,
    placedGenes,
    ticks: genomicTicks(window.start, window.end, Math.max(2, Math.floor(plotWidth / 110))),
    plotLeft,
    plotWidth,
    x,
  };
}

function paint({ ctx, size, scene, tokens, wash, activeKey, keyboard }: PaintContext<TracksScene>): void {
  const { input, marks, placedGenes, ticks, plotLeft, plotWidth, x } = scene;
  const { window } = input;
  const span = window.end - window.start;
  const right = plotLeft + plotWidth;
  const bottom = size.height;
  const tissueCount = input.tissues.length;

  // ── Row labels ──
  ctx.font = sans(tokens, TEXT_LABEL);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = tokens.muted;
  ctx.fillText("Genes", plotLeft - 12, GENES_TOP + (GENE_LANES * GENE_LANE_HEIGHT) / 2);
  input.tissues.forEach((name, index) => {
    ctx.fillText(fitText(ctx, name, plotLeft - 16), plotLeft - 12, tissueTop(index) + TRACK_HEIGHT / 2);
  });
  ctx.fillText("Methylation", plotLeft - 12, methylationTop(tissueCount) + METHYLATION_HEIGHT / 2);

  // Everything below is positioned by genome coordinate, so it is clipped
  // to the plot and can never run into the labels.
  ctx.save();
  ctx.beginPath();
  ctx.rect(plotLeft, 0, plotWidth, bottom);
  ctx.clip();

  // ── Ruler ──
  ctx.font = mono(tokens, TEXT_TICK);
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillStyle = tokens.muted;
  for (const tick of ticks) {
    const tx = x(tick);
    hairline(ctx, tx, 0, tx, bottom, tokens.border);
    ctx.fillText(formatPosition(tick, span), tx + 4, 6);
  }

  // ── The focus gene, as a band through every row ──
  const focus = placedGenes.find((placed) => placed.gene.id === input.focusGeneId);
  if (focus) {
    ctx.save();
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = tokens.interactive;
    ctx.fillRect(focus.x1, RULER_HEIGHT, Math.max(1, focus.x2 - focus.x1), bottom - RULER_HEIGHT);
    ctx.restore();
  }

  // ── Genes ──
  ctx.font = sans(tokens, TEXT_TICK);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const placed of placedGenes) {
    const isFocus = placed.gene.id === input.focusGeneId;
    const top = GENES_TOP + placed.lane * GENE_LANE_HEIGHT;
    const barY = top + GENE_LANE_HEIGHT - GENE_BAR - 2;
    const width = Math.max(2, placed.x2 - placed.x1);
    const color = isFocus ? tokens.interactive : tokens.feature;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(placed.x1, barY, width, GENE_BAR, 2);
    ctx.fill();

    // The transcription start: a tick that rises at the gene's 5' end and
    // points the way the gene is read.
    const forward = placed.gene.strand !== "-";
    const tss = forward ? placed.x1 : placed.x2;
    if (tss > plotLeft && tss < right) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(tss, barY);
      ctx.lineTo(tss, barY - TSS_TICK);
      ctx.lineTo(tss + (forward ? TSS_TICK : -TSS_TICK), barY - TSS_TICK);
      ctx.stroke();
    }

    if (placed.label) {
      ctx.fillStyle = isFocus ? tokens.text : tokens.muted;
      ctx.fillText(placed.label, placed.labelX, barY - 4);
    }
  }

  // ── Tissue rows ──
  // The row's own fill is the background state, so only marked stretches
  // need drawing. Segments are painted state by state: one fill colour is
  // set per state, not per segment.
  for (let index = 0; index < tissueCount; index++) {
    ctx.fillStyle = tokens.states[input.backgroundState];
    ctx.fillRect(plotLeft, tissueTop(index), plotWidth, TRACK_HEIGHT);
  }
  const byState = new Map<number, Segment[]>();
  for (const mark of marks) {
    if (mark.kind !== "segment") continue;
    const list = byState.get(mark.segment.state);
    if (list) list.push(mark.segment);
    else byState.set(mark.segment.state, [mark.segment]);
  }
  for (const [state, segments] of byState) {
    ctx.globalAlpha = input.isolatedState !== null && input.isolatedState !== state ? tokens.alphaContext : 1;
    ctx.fillStyle = tokens.states[state];
    for (const segment of segments) {
      const x1 = x(segment.start);
      // At least a pixel, so a 200 bp state still shows when zoomed far out.
      ctx.fillRect(x1, tissueTop(segment.tissue), Math.max(1, x(segment.end) - x1), TRACK_HEIGHT);
    }
  }
  ctx.globalAlpha = 1;

  // ── Super-enhancers: a bar riding above the tissue it belongs to ──
  ctx.fillStyle = tokens.feature;
  for (const mark of marks) {
    if (mark.kind !== "enhancer") continue;
    const x1 = x(mark.enhancer.start);
    ctx.fillRect(x1, tissueTop(mark.enhancer.tissue) - ENHANCER_BAR - 2, Math.max(2, x(mark.enhancer.end) - x1), ENHANCER_BAR);
  }

  // ── Methylation ──
  // The common regions are context and drawn recessive; the tissue-specific
  // ones are the signal and take the diverging pair.
  const methylationY = methylationTop(tissueCount);
  for (const kind of ["common", "hypo", "hyper"] as const) {
    ctx.globalAlpha = kind === "common" ? tokens.alphaContext * 1.5 : 1;
    ctx.fillStyle = kind === "common" ? tokens.ghost : kind === "hypo" ? tokens.down : tokens.up;
    for (const mark of marks) {
      if (mark.kind !== "methylation" || mark.region.kind !== kind) continue;
      const x1 = x(mark.region.start);
      const inset = kind === "common" ? 5 : 0;
      ctx.fillRect(x1, methylationY + inset, Math.max(kind === "common" ? 1 : 2, x(mark.region.end) - x1), METHYLATION_HEIGHT - inset * 2);
    }
  }
  ctx.globalAlpha = 1;

  // ── The active mark ──
  // An unmarked stretch is not in `marks`, so it gets no ring: its tooltip
  // is the readout.
  const active = activeKey ? marks.find((mark) => mark.key === activeKey) : undefined;
  if (active) ring(ctx, drawnBox(active, scene), tokens, wash(active.key), keyboard, 2);
  ctx.restore();
}

/** Where a mark is actually painted, which can be smaller than its hit target. */
function drawnBox(mark: TrackMark, scene: TracksScene): Mark {
  const { x, plotLeft, plotWidth } = scene;
  const clip = (start: number, end: number) => {
    const x1 = Math.max(plotLeft, x(start));
    const x2 = Math.min(plotLeft + plotWidth, x(end));
    return { x: x1, w: Math.max(2, x2 - x1) };
  };
  if (mark.kind === "segment") return { key: mark.key, ...clip(mark.segment.start, mark.segment.end), y: mark.y, h: mark.h };
  if (mark.kind === "enhancer") {
    return { key: mark.key, ...clip(mark.enhancer.start, mark.enhancer.end), y: mark.y + mark.h - ENHANCER_BAR - 2, h: ENHANCER_BAR };
  }
  if (mark.kind === "methylation") return { key: mark.key, ...clip(mark.region.start, mark.region.end), y: mark.y, h: mark.h };
  return { key: mark.key, ...clip(mark.gene.start, mark.gene.end), y: mark.y + mark.h - GENE_BAR - 2, h: GENE_BAR };
}

/**
 * The mark under a point.
 *
 * Where hit targets overlap (a thin mark's target is padded, and a
 * tissue-specific methylated region can sit on a common one) the narrower
 * mark is the one being aimed at. A point in a tissue row that no segment
 * covers is in the background state, which is never fetched: the stretch
 * between its neighbours is worked out here so the background reads out too.
 */
function hitTest(scene: TracksScene, px: number, py: number): TrackMark | null {
  if (px < scene.plotLeft) return null;
  let best: TrackMark | null = null;
  let bestWidth = Infinity;
  for (const mark of scene.marks) {
    if (px < mark.x || px > mark.x + mark.w || py < mark.y || py > mark.y + mark.h) continue;
    if (mark.w < bestWidth) {
      best = mark;
      bestWidth = mark.w;
    }
  }
  return best ?? backgroundAt(scene, px, py);
}

function backgroundAt(scene: TracksScene, px: number, py: number): TrackMark | null {
  const { input, plotLeft, plotWidth, x } = scene;
  const tissue = input.tissues.findIndex((_, index) => py >= tissueTop(index) && py <= tissueTop(index) + TRACK_HEIGHT);
  if (tissue < 0) return null;

  const { window } = input;
  const at = window.start + ((px - plotLeft) / plotWidth) * (window.end - window.start);
  // The nearest marked segment on each side bounds the unmarked stretch.
  let start = -Infinity;
  let end = Infinity;
  for (const segment of input.segments) {
    if (segment.tissue !== tissue) continue;
    if (segment.end <= at && segment.end > start) start = segment.end;
    if (segment.start >= at && segment.start < end) end = segment.start;
  }
  const clipped = start < window.start || end > window.end;
  start = Math.max(start, window.start);
  end = Math.min(end, window.end);
  const x1 = x(start);
  return {
    key: `gap:${tissue}:${Math.round(start)}`,
    kind: "segment",
    segment: { tissue, start, end, state: input.backgroundState },
    clipped,
    x: x1,
    y: tissueTop(tissue),
    w: Math.max(1, x(end) - x1),
    h: TRACK_HEIGHT,
  };
}

export function tracksSpec(input: TracksInput, measure: (text: string) => number): PlotSpec<TracksScene, TrackMark> {
  return {
    height: () => tracksHeight(input.tissues.length),
    layout: (size) => layout(input, size, measure),
    paint,
    marks: (scene) => scene.marks,
    hitTest,
    gestures: input.gestures,
  };
}
