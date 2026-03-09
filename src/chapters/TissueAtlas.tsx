import { useRef, useEffect, useCallback, useState, useMemo } from "react";
import { SizeRatchet, StableCounter } from "stablekit.ts";
import { TISSUE_CODES, TISSUE_NAMES, STUDY_STATS } from "../data/study";
import { longestValue } from "../data/profile";
import type { TissueCode } from "../data/study";
import { heatmapColor, divergingColor, divergingTextColor, setupCanvas, tissueColor } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";
import { ticker } from "../lib/AnimationTicker";

// ── Geometry ──

const COLS = TISSUE_CODES.length;
const CELL = 32;
const GAP = 2;
const CELL_STEP = CELL + GAP;
const CELLS_W = COLS * CELL_STEP;
const TISSUE_LABEL_H = 80;
const MAX_GENES = 200;
const MAX_ROWS = MAX_GENES;
const LONGEST_GENE = longestValue("expression_wide", "gene_id");
const LONGEST_TISSUE = Object.values(TISSUE_NAMES).reduce((a, b) => a.length >= b.length ? a : b, "");
// The grid's auto column must fit labels from ALL tab panels; pick the longest
const LONGEST_ROW_LABEL = LONGEST_GENE.length >= LONGEST_TISSUE.length ? LONGEST_GENE : LONGEST_TISSUE;


// ── Data types ──

interface GeneRow {
  gene_id: string;
  symbol: string;
  top_tissue: string;
  max_z: number;
  [key: string]: string | number;
}

interface TooltipData {
  x: number;
  y: number;
  symbol: string;
  tissue: string;
  fpkm: number;
  zscore: number;
  topTissue: string;
  maxZ: number;
}

// ── SQL builder ──

const TC = TISSUE_CODES;
const RAW_COLS = TC.map((t) => `"${t}"`).join(", ");
const LOG_COLS = TC.map((t) => `LOG2("${t}" + 1) AS l_${t}`).join(", ");
const LOG_SUM = TC.map((t) => `l_${t}`).join(" + ");
const VAR_TERMS = (mu: string) =>
  TC.map((t) => `POWER(l_${t} - ${mu}, 2)`).join(" + ");
const Z_COLS = TC.map((t) => `(l_${t} - mu) / NULLIF(sigma, 0) AS z_${t}`).join(",\n    ");
const Z_GREATEST = `GREATEST(${TC.map((t) => `z_${t}`).join(", ")})`;
const TOP_CASE = TC.map((t) => `WHEN z_${t} = max_z THEN '${t}'`).join(" ");

function buildSQL(
  exprFloor: number,
  percentileMin: number,
  totalGenes: number,
): string {
  return `
    WITH names AS (
      SELECT GeneID, "Gene name" FROM tissue_specific_genes
      UNION
      SELECT GeneID, "Gene name" FROM species_specific_genes
    ),
    base AS (
      SELECT gene_id, ${RAW_COLS}, ${LOG_COLS}
      FROM expression_wide
      WHERE GREATEST(${RAW_COLS}) > ${exprFloor}
    ),
    with_mu AS (
      SELECT *, (${LOG_SUM}) / ${COLS}.0 AS mu
      FROM base
    ),
    with_sigma AS (
      SELECT *, SQRT((${VAR_TERMS("mu")}) / ${COLS - 1}.0) AS sigma
      FROM with_mu
    ),
    zscored AS (
      SELECT *, ${Z_COLS}
      FROM with_sigma
    ),
    with_max AS (
      SELECT *, ${Z_GREATEST} AS max_z
      FROM zscored
    ),
    with_top AS (
      SELECT *, CASE ${TOP_CASE} END AS top_tissue
      FROM with_max
      WHERE max_z >= 1.0
    ),
    filtered AS (
      SELECT wt.*
      FROM with_top wt
      JOIN gene_percentiles gp
        ON wt.gene_id = gp.gene_id AND wt.top_tissue = gp.tissue_code
      WHERE gp.percentile >= ${percentileMin / 100}
    )
    SELECT
      f.gene_id, COALESCE(n."Gene name", f.gene_id) AS symbol,
      ${TC.map((t) => `f."${t}"`).join(", ")},
      ${TC.map((t) => `f.z_${t}`).join(", ")},
      f.max_z, f.top_tissue
    FROM filtered f
    LEFT JOIN names n ON f.gene_id = n.GeneID
    ORDER BY f.max_z DESC
    LIMIT ${totalGenes}`;
}

// ── Animated grid factory (shared by heatmap + correlation matrix) ──

interface GridConfig {
  maxSlots: number;
  cols: number;
  widthPx: number;
  colorFn: (t: number) => string;
  /** Optional per-cell visibility mask (for triangular grids). null = all visible. */
  mask?: (row: number, col: number) => boolean;
}

function AnimatedGrid(config: GridConfig) {
  const { maxSlots, cols, widthPx, colorFn, mask } = config;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animatorRef = useRef<SpringAnimator | null>(null);
  const activeRowsRef = useRef(0);
  const lastNormalizedRef = useRef<number[]>([]);
  const pulseTickRef = useRef<((now: number) => boolean) | null>(null);
  const highlightColRef = useRef(-1);

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rows = activeRowsRef.current;
    if (rows === 0) return;
    const h = rows * CELL_STEP;
    const ctx = setupCanvas(canvas, widthPx, h);
    ctx.clearRect(0, 0, widthPx, h);

    const hl = highlightColRef.current;
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        if (mask && !mask(i, j)) continue;
        ctx.globalAlpha = hl >= 0 && j !== hl ? 0.3 : 1.0;
        const t = positions[i * cols + j];
        ctx.fillStyle = colorFn(t);
        ctx.beginPath();
        ctx.roundRect(j * CELL_STEP, i * CELL_STEP, CELL, CELL, 3);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1.0;
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(maxSlots, paint);
    return () => {
      animatorRef.current?.dispose();
      if (pulseTickRef.current) ticker.unsubscribe(pulseTickRef.current);
    };
  }, [paint]);

  return {
    canvasRef,
    setNormalized(values: number[], rowCount: number) {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
        pulseTickRef.current = null;
      }
      activeRowsRef.current = rowCount;
      if (!animatorRef.current) return;
      lastNormalizedRef.current = values.slice();
      const padded = values.slice();
      while (padded.length < maxSlots) padded.push(0);
      animatorRef.current.setNormalized(padded);
    },
    startPulse(rows: number) {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
      }
      activeRowsRef.current = rows;

      const base = lastNormalizedRef.current;
      const hasBase = base.length > 0;
      const startTime = performance.now();
      const targets: number[] = new Array(maxSlots).fill(0);

      const tick = (now: number): boolean => {
        if (!animatorRef.current) return false;
        const elapsed = (now - startTime) / 1000;
        for (let i = 0; i < rows; i++) {
          for (let j = 0; j < cols; j++) {
            const idx = i * cols + j;
            const phase = i * 0.3 + j * 0.5 + elapsed * 3.0;
            const wave = Math.sin(phase) * 0.5 + 0.5;
            if (hasBase && idx < base.length) {
              targets[idx] = base[idx] * (0.6 + 0.4 * wave);
            } else {
              targets[idx] = 0.05 + 0.10 * wave;
            }
          }
        }
        animatorRef.current.setNormalized(targets);
        return true;
      };

      pulseTickRef.current = tick;
      ticker.subscribe(tick);
    },
    stopPulse() {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
        pulseTickRef.current = null;
      }
    },
    setHighlightCol(col: number) {
      highlightColRef.current = col;
      if (!pulseTickRef.current && animatorRef.current && lastNormalizedRef.current.length > 0) {
        const cached = lastNormalizedRef.current.slice();
        while (cached.length < maxSlots) cached.push(0);
        animatorRef.current.setNormalized(cached);
      }
    },
  };
}

// ── Heatmap grid (delegates to AnimatedGrid) ──

function ExpressionHeatmap() {
  const grid = AnimatedGrid({
    maxSlots: MAX_ROWS * COLS,
    cols: COLS,
    widthPx: CELLS_W,
    colorFn: heatmapColor,
  });

  return {
    canvasRef: grid.canvasRef,
    setData(genes: GeneRow[], co: number[] = TC.map((_, i) => i)) {
      const normalized: number[] = [];
      for (const gene of genes) {
        for (const ci of co) {
          const tc = TC[ci];
          const z = Number(gene[`z_${tc}`]) || 0;
          normalized.push(Math.max(0, Math.min(1, (z + 3) / 6)));
        }
      }
      grid.setNormalized(normalized, genes.length);
    },
    startPulse: grid.startPulse,
    stopPulse: grid.stopPulse,
    setHighlightCol: grid.setHighlightCol,
  };
}


// ── Tissue correlation matrix ──

const COR_GRID_W = COLS * CELL_STEP;

// Diverging color mapped to 0..1 range for the animator (0.5 = zero correlation)
function corColor(t: number): string {
  return divergingColor((t - 0.5) * 2); // 0..1 → -1..1
}

// Upper-left triangle mask: fill where c + r < n - 1
function corMask(r: number, c: number): boolean {
  return c + r < COLS - 1;
}

function useCorrelationData(genes: GeneRow[] | null): CorrelationData {
  return useMemo<CorrelationData>(() => {
    const n = COLS;
    const defaultOrder = TC.map((_, i) => i);
    if (!genes || genes.length < 3) return { colOrder: [...defaultOrder].reverse(), rowOrder: [...defaultOrder], normalized: [] as number[], topPairs: [], bottomPairs: [] };

    const vecs = TC.map((t) => genes.map((g) => Number(g[`z_${t}`]) || 0));
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const pearson = (a: number[], b: number[]) => {
      const ma = mean(a), mb = mean(b);
      let num = 0, da = 0, db = 0;
      for (let i = 0; i < a.length; i++) {
        const x = a[i] - ma, y = b[i] - mb;
        num += x * y; da += x * x; db += y * y;
      }
      return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
    };

    const corMatrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) {
      corMatrix[i][i] = 1;
      for (let j = 0; j < i; j++) {
        const r = pearson(vecs[i], vecs[j]);
        corMatrix[i][j] = r;
        corMatrix[j][i] = r;
      }
    }

    const baseOrder = nnOrder(corMatrix);
    const colOrder = [...baseOrder].reverse();
    const rowOrder = [...baseOrder];

    // Flatten to n×n grid, mapping correlation -1..1 → 0..1 for the animator
    const normalized: number[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const ti = rowOrder[r];
        const tj = colOrder[c];
        const corr = corMatrix[ti][tj];
        normalized.push((corr + 1) / 2); // -1..1 → 0..1
      }
    }

    // Extract top-3 and bottom-3 pairs for narrator
    const pairs: { a: string; b: string; r: number }[] = [];
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < i; j++) {
        pairs.push({ a: TC[i], b: TC[j], r: corMatrix[i][j] });
      }
    }
    pairs.sort((a, b) => b.r - a.r);
    const topPairs = pairs.slice(0, 3);
    const bottomPairs = pairs.slice(-3).reverse();

    return { colOrder, rowOrder, normalized, topPairs, bottomPairs };
  }, [genes]);
}

interface CorrelationData {
  colOrder: number[];
  rowOrder: number[];
  normalized: number[];
  topPairs: { a: string; b: string; r: number }[];
  bottomPairs: { a: string; b: string; r: number }[];
}


// ── Greedy nearest-neighbor ordering (works for both axes) ──

function nnOrder(vecs: number[][]): number[] {
  if (vecs.length <= 1) return vecs.map((_, i) => i);

  const dist = (a: number[], b: number[]) => {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
    return sum;
  };

  const used = new Set<number>();
  const order: number[] = [];

  // Start with element 0
  let curr = 0;
  order.push(curr);
  used.add(curr);

  while (order.length < vecs.length) {
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < vecs.length; i++) {
      if (used.has(i)) continue;
      const d = dist(vecs[curr], vecs[i]);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    order.push(best);
    used.add(best);
    curr = best;
  }

  return order;
}

function clusterRows(genes: GeneRow[]): GeneRow[] {
  if (genes.length <= 2) return genes;

  // Row vectors: each gene is a vector of z-scores across tissues
  const rowVecs = genes.map((g) => TC.map((t) => Number(g[`z_${t}`]) || 0));
  const rowOrder = nnOrder(rowVecs);

  return rowOrder.map((i) => genes[i]);
}

// ── Component ──

const transformGenes = (rows: Record<string, unknown>[]) => rows as unknown as GeneRow[];

interface TissueAtlasProps {
  onAdvisorMessage: (text: string) => void;
}

export function TissueAtlas({ onAdvisorMessage }: TissueAtlasProps) {
  const [sortTissue, setSortTissue] = useState<TissueCode | null>(null);
  const [totalGenes, setTotalGenes] = useState(80);
  const [exprFloorLog, setExprFloorLog] = useState(2.0); // log10 → 100 FPKM
  const [percentileMin, setPercentileMin] = useState(90);
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);
  const [heatmapTab, setHeatmapTab] = useState<"raw" | "correlation">("raw");
  const lastCellRef = useRef<{ row: number; col: number } | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const canopyRef = useRef<HTMLDivElement>(null);

  // Clustered column order (debounced for smooth transitions)
  const defaultColOrder = TC.map((_, i) => i);
  const [colOrder, setColOrder] = useState(defaultColOrder);
  const colOrderRef = useRef(defaultColOrder);

  // Nav ejection — push navbar off-screen when canopy sticks
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const nav = document.querySelector(".nav-header") as HTMLElement | null;
    if (!sentinel || !nav) return;

    const navH = nav.getBoundingClientRect().height;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          nav.dataset.state = "ejected";
        } else {
          delete nav.dataset.state;
        }
      },
      { rootMargin: `-${navH}px 0px 0px 0px` },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const exprFloor = Math.round(Math.pow(10, exprFloorLog));

  const heatmap = ExpressionHeatmap();
  const corGrid = AnimatedGrid({
    maxSlots: COLS * COLS,
    cols: COLS,
    widthPx: COR_GRID_W,
    colorFn: corColor,
    mask: corMask,
  });

  const sql = buildSQL(exprFloor, percentileMin, totalGenes);

  // Debounce SQL so dragging sliders doesn't fire a query every tick
  const [debouncedSql, setDebouncedSql] = useState(sql);
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSql(sql), 100);
    return () => clearTimeout(id);
  }, [sql]);

  const { data: genes, loading: genesLoading } = useQuery<GeneRow[]>(debouncedSql, transformGenes);

  const corData = useCorrelationData(genes ?? null);

  // Correlation grid data push
  useEffect(() => {
    if (genesLoading || !genes || corData.normalized.length === 0) {
      corGrid.startPulse(COLS);
    } else {
      corGrid.setNormalized(corData.normalized, COLS);
    }
    return () => { corGrid.stopPulse(); };
  }, [corData.normalized, genesLoading, genes]);

  // ── Parameter diff tracking (for Claude narration) ──

  interface ParamSnapshot {
    sortTissue: TissueCode | null;
    exprFloor: number;
    percentileMin: number;
    totalGenes: number;
    resultCount: number;
  }

  const prevParamsRef = useRef<ParamSnapshot | null>(null);
  const [queryDiff, setQueryDiff] = useState<string>("");

  const resultCount = genes?.length ?? 0;

  useEffect(() => {
    const prev = prevParamsRef.current;
    const curr: ParamSnapshot = { sortTissue, exprFloor, percentileMin, totalGenes, resultCount };
    prevParamsRef.current = curr;

    if (!prev) return;

    const changes: string[] = [];

    if (prev.sortTissue !== curr.sortTissue) {
      const from = prev.sortTissue ? TISSUE_NAMES[prev.sortTissue] : "All Tissues";
      const to = curr.sortTissue ? TISSUE_NAMES[curr.sortTissue] : "All Tissues";
      changes.push(`Target tissue: ${from} → ${to}`);
    }
    if (prev.totalGenes !== curr.totalGenes) {
      const dir = curr.totalGenes > prev.totalGenes ? "increased" : "decreased";
      changes.push(`Gene count: ${prev.totalGenes} → ${curr.totalGenes} (${dir})`);
    }
    if (prev.exprFloor !== curr.exprFloor) {
      const dir = curr.exprFloor > prev.exprFloor ? "raised" : "lowered";
      changes.push(`Expression floor: ${prev.exprFloor.toLocaleString()} → ${curr.exprFloor.toLocaleString()} FPKM (${dir})`);
    }
    if (prev.percentileMin !== curr.percentileMin) {
      const dir = curr.percentileMin > prev.percentileMin ? "tightened" : "relaxed";
      changes.push(`Tissue percentile: p${prev.percentileMin} → p${curr.percentileMin} (${dir})`);
    }
    if (prev.resultCount !== curr.resultCount && prev.resultCount > 0) {
      const delta = curr.resultCount - prev.resultCount;
      const sign = delta > 0 ? "+" : "";
      changes.push(`Result set: ${prev.resultCount} → ${curr.resultCount} genes (${sign}${delta})`);
    }

    if (changes.length > 0) setQueryDiff(changes.join("\n"));
  }, [sortTissue, exprFloor, percentileMin, totalGenes, resultCount]);

  // ── Claude narrator ──

  const lastNarratedGenesRef = useRef<string>("");
  const hasInteractedRef = useRef(false);

  // Track deltas silently, fire to advisor only when results settle
  const pendingDiffRef = useRef<string>("");

  useEffect(() => {
    if (!queryDiff) return;
    hasInteractedRef.current = true;
    pendingDiffRef.current = queryDiff;
  }, [queryDiff]);

  useEffect(() => {
    if (!hasInteractedRef.current) return;
    if (!genes || genes.length === 0 || genesLoading) return;

    // Distribution: how many genes are tissue-specific for each tissue
    const tissueCounts: Record<string, number> = {};
    for (const g of genes) {
      const t = g.top_tissue as string;
      tissueCounts[t] = (tissueCounts[t] || 0) + 1;
    }
    const distribution = Object.entries(tissueCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([tc, n]) => `${TISSUE_NAMES[tc as TissueCode] || tc}: ${n}`)
      .join(", ");

    // Most specific genes (sorted by max_z descending from the original query order)
    const bySpecificity = [...genes].sort((a, b) => Number(b.max_z) - Number(a.max_z));
    const topSpecific = bySpecificity.slice(0, 5).map((g) => {
      const tissue = TISSUE_NAMES[g.top_tissue as TissueCode] || g.top_tissue;
      const name = g.symbol.startsWith("ENSCAFG") ? `${g.symbol} (uncharacterized)` : g.symbol;
      return `${name} (${tissue}, z=${Number(g.max_z).toFixed(1)})`;
    });

    // Tissue correlations
    const pairFmt = (p: { a: string; b: string; r: number }) =>
      `${TISSUE_NAMES[p.a as TissueCode]}–${TISSUE_NAMES[p.b as TissueCode]}: r=${p.r.toFixed(2)}`;
    const corSummary = corData.topPairs.length > 0
      ? `Most correlated: ${corData.topPairs.map(pairFmt).join(", ")}. Least correlated: ${corData.bottomPairs.map(pairFmt).join(", ")}.`
      : "";

    const results = [
      `${genes.length} genes after filtering (expression floor ${exprFloor} FPKM, tissue percentile ≥p${percentileMin}).`,
      `Tissue distribution: ${distribution}.`,
      `Most tissue-specific genes (by z-score): ${topSpecific.join(", ")}.`,
      corSummary,
    ].filter(Boolean).join("\n");

    if (results === lastNarratedGenesRef.current) return;
    lastNarratedGenesRef.current = results;

    const diff = pendingDiffRef.current;
    pendingDiffRef.current = "";
    onAdvisorMessage(diff ? `${diff}\n\n${results}` : results);
  }, [genes, genesLoading, corData]);

  const expectedRows = totalGenes;
  const loading = genesLoading || !genes;

  // Column order: driven by correlation clustering
  useEffect(() => {
    if (corData.colOrder.length > 0) {
      colOrderRef.current = corData.colOrder;
      setColOrder(corData.colOrder);
    }
  }, [corData.colOrder]);

  // Cluster rows when data arrives; debounce visual update
  useEffect(() => {
    if (!genes || genes.length === 0) return;
    const id = setTimeout(() => {
      const rows = clusterRows(genes);
      heatmap.setData(rows, colOrderRef.current);
    }, 150);
    return () => clearTimeout(id);
  }, [genes, corData.colOrder]);

  // Physics-driven loading pulse
  useEffect(() => {
    if (loading) {
      heatmap.startPulse(genes?.length ?? expectedRows);
    } else {
      heatmap.stopPulse();
    }
    return () => { heatmap.stopPulse(); };
  }, [loading, expectedRows]);

  // Highlight active tissue column
  useEffect(() => {
    heatmap.setHighlightCol(sortTissue ? colOrder.indexOf(TC.indexOf(sortTissue)) : -1);
  }, [sortTissue, colOrder]);

  const displayRows = genes?.length ?? (loading ? expectedRows : 0);
  const cellsH = displayRows * CELL_STEP;

  // Hit-testing — canvas coordinates start at (0,0), no label offsets
  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!genes || genes.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const col = Math.floor(x / CELL_STEP);
    const row = Math.floor(y / CELL_STEP);

    if (col < 0 || col >= COLS || row < 0 || row >= genes.length) {
      if (lastCellRef.current !== null) {
        lastCellRef.current = null;
        setTooltip(null);
      }
      return;
    }

    const cellX = x - col * CELL_STEP;
    const cellY = y - row * CELL_STEP;
    if (cellX > CELL || cellY > CELL) {
      if (lastCellRef.current !== null) {
        lastCellRef.current = null;
        setTooltip(null);
      }
      return;
    }

    if (lastCellRef.current?.row === row && lastCellRef.current?.col === col) return;
    lastCellRef.current = { row, col };

    const gene = genes[row];
    const tissue = TC[colOrderRef.current[col]];
    setTooltip({
      x: (col + 1) * CELL_STEP + 4,
      y: row * CELL_STEP,
      symbol: String(gene.symbol),
      tissue: TISSUE_NAMES[tissue],
      fpkm: Number(gene[tissue]) || 0,
      zscore: Number(gene[`z_${tissue}`]) || 0,
      topTissue: TISSUE_NAMES[gene.top_tissue as TissueCode] || String(gene.top_tissue),
      maxZ: Number(gene.max_z) || 0,
    });
  }

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Tissue Transcriptome Atlas</h2>
        <p>
          RNA-seq expression across {STUDY_STATS.tissues} tissues from
          the domestic dog. Genes filtered by within-tissue expression percentile.
        </p>
      </div>

      <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
        <div>
          <div className="stat-value">{STUDY_STATS.genesProfiled.toLocaleString()}</div>
          <div className="stat-label">Genes Quantified</div>
        </div>
        <div>
          <div className="stat-value">{STUDY_STATS.tissues.toLocaleString()}</div>
          <div className="stat-label">Tissues Profiled</div>
        </div>
        <div>
          <div className="stat-value">{genes?.length ?? "..."}</div>
          <div className="stat-label">Genes Shown</div>
        </div>
      </div>

      {/* Sentinel: triggers nav ejection when it scrolls past the navbar */}
      <div ref={sentinelRef} />

      {/* Tab group + canopy sidebar layout */}
      <div
        className="canvas-frame sidebar"
        style={{ gridTemplateColumns: "auto min-content", overflow: "visible", paddingLeft: 0 } as React.CSSProperties}
      >

      {/* ── Left column: tab-group as a single CSS grid ── */}
      <div
        className="tab-group"
        style={{
          display: "grid",
          gridTemplateColumns: `auto ${CELLS_W}px`,
          width: "max-content",
          margin: "0 auto",
        }}
      >
        {/* ── Sticky header: tab bar + shared column labels ── */}
        <div
          style={{
            gridColumn: "1 / -1",
            display: "grid",
            gridTemplateColumns: "subgrid",
            position: "sticky",
            top: 0,
            zIndex: "var(--z-nav)",
            backgroundColor: "var(--color-surface-raised)",
          }}
        >
          {/* Tab bar spans both columns */}
          <div className="tab-group__bar" role="tablist" style={{ gridColumn: "1 / -1" }}>
            <button
              className="tab-group__tab"
              role="tab"
              aria-selected={heatmapTab === "raw"}
              onClick={() => setHeatmapTab("raw")}
            >
              Raw Values
            </button>
            <button
              className="tab-group__tab"
              role="tab"
              aria-selected={heatmapTab === "correlation"}
              onClick={() => setHeatmapTab("correlation")}
            >
              Correlation
            </button>
          </div>
          {/* Reserve: sizes the auto column for the longest label across all tabs */}
          <StableCounter
            value=""
            reserve={LONGEST_ROW_LABEL}
            style={{
              height: 0,
              overflow: "hidden",
              paddingRight: "var(--space-element)",
              fontSize: "var(--text-label)",
              fontFamily: "var(--font-code)",
              fontWeight: "var(--weight-semibold)",
            }}
          />
          {/* Shared column labels (col 2) */}
          <div
            style={{
              display: "flex",
              height: TISSUE_LABEL_H,
              alignItems: "flex-end",
              overflow: "visible",
            }}
          >
            {colOrder.map((ci) => {
              const tc = TC[ci];
              const colors = tissueColor(TISSUE_NAMES[tc]);
              return (
                <div
                  key={tc}
                  style={{
                    width: CELL_STEP,
                    position: "relative",
                    height: "100%",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      bottom: 4,
                      left: CELL_STEP / 2,
                      transformOrigin: "0% 100%",
                      transform: "rotate(-60deg)",
                      whiteSpace: "nowrap",
                      fontSize: "var(--text-label)",
                      fontFamily: "var(--font-code)",
                      fontWeight: "var(--weight-medium)",
                      color: colors.text,
                      opacity: sortTissue && sortTissue !== tc ? 0.3 : 1,
                    }}
                  >
                    {TISSUE_NAMES[tc]}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Correlation panel ── */}
        {/* Row labels (col 1) */}
        <div
          style={{
            display: heatmapTab === "correlation" ? "flex" : "none",
            flexDirection: "column",
            alignItems: "flex-end",
            paddingRight: "var(--space-element)",
          }}
        >
          {corData.rowOrder.map((ci) => (
            <span
              key={TC[ci]}
              style={{
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                color: tissueColor(TISSUE_NAMES[TC[ci]]).text,
                height: CELL_STEP,
                lineHeight: `${CELL_STEP}px`,
                textAlign: "right",
              }}
            >
              {TISSUE_NAMES[TC[ci]]}
            </span>
          ))}
        </div>
        {/* Canvas + caption (col 2) */}
        <div style={{ display: heatmapTab === "correlation" ? undefined : "none" }}>
          <canvas
            ref={corGrid.canvasRef}
            style={{ width: CELLS_W, height: CELLS_W, cursor: "crosshair" }}
            onClick={(e) => {
              if (corData.normalized.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const x = e.clientX - rect.left;
              const y = e.clientY - rect.top;
              const col = Math.floor(x / CELL_STEP);
              const row = Math.floor(y / CELL_STEP);
              if (col < 0 || col >= COLS || row < 0 || row >= COLS) return;
              if (!corMask(row, col)) return; // outside the triangle
              const corr = corData.normalized[row * COLS + col] * 2 - 1;
              const tRow = TISSUE_NAMES[TC[corData.rowOrder[row]]];
              const tCol = TISSUE_NAMES[TC[colOrder[col]]];
              onAdvisorMessage(
                `USER CLICKED correlation cell: ${tRow} × ${tCol} (r=${corr.toFixed(2)}).\n` +
                `Current filters: ${genes?.length ?? "?"} genes, expression floor ${exprFloor.toLocaleString()} FPKM, tissue percentile ≥p${percentileMin}${sortTissue ? `, focus tissue: ${TISSUE_NAMES[sortTissue]}` : ""}.\n` +
                `Why are these tissues ${corr > 0.5 ? "so similar" : corr < 0 ? "anti-correlated" : "weakly correlated"} in their gene expression? ` +
                `What shared or divergent biology (chromatin states, super-enhancers, methylation) explains this?`
              );
            }}
          />
          <p className="text-caption color-muted" style={{ paddingTop: "var(--space-3)" }}>
            Pearson correlation between tissues across {genes?.length ?? "..."} filtered genes.
            Click a cell to ask the advisor. Adjust sliders to see how correlations shift.
          </p>
        </div>

        {/* ── Raw values panel ── */}
        {/* Gene labels (col 1) */}
        <div
          style={{
            display: heatmapTab === "raw" ? "flex" : "none",
            flexDirection: "column",
          }}
        >
          {genes ? genes.map((g) => (
            <div
              key={g.gene_id}
              style={{
                height: CELL_STEP,
                display: "flex",
                alignItems: "center",
                justifyContent: "flex-end",
                paddingRight: "var(--space-element)",
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                fontWeight: "var(--weight-semibold)",
                color: "var(--color-text)",
                whiteSpace: "nowrap",
              }}
            >
              {g.symbol}
            </div>
          )) : (
            <div style={{ height: cellsH }} />
          )}
        </div>
        {/* Canvas + tooltip + legend (col 2) */}
        <div style={{ display: heatmapTab === "raw" ? undefined : "none" }}>
          <div style={{ position: "relative" }}>
            <canvas
              ref={heatmap.canvasRef}
              onMouseMove={handleMouseMove}
              onClick={() => {
                if (!tooltip || !genes) return;
                const row = genes.find((g) => g.symbol === tooltip.symbol);
                if (!row) return;

                // Build full expression profile across all tissues
                const profile = TC.map((tc) => {
                  const fpkm = Number(row[tc]) || 0;
                  return `${TISSUE_NAMES[tc]}: ${fpkm.toLocaleString()} FPKM`;
                }).join(", ");

                const isUncharacterized = tooltip.symbol.startsWith("ENSCAFG");
                onAdvisorMessage(
                  `USER CLICKED: ${tooltip.symbol}${isUncharacterized ? " (no known gene name — uncharacterized in dogs)" : ""}.\n` +
                  `Expression across all tissues: ${profile}.\n` +
                  `Top tissue: ${tooltip.topTissue} (z=${tooltip.maxZ.toFixed(1)}). ` +
                  `Clicked tissue: ${tooltip.tissue} (${tooltip.fpkm.toLocaleString()} FPKM, z=${tooltip.zscore.toFixed(1)}).\n` +
                  `Explain what this pattern means biologically. Compare to previous clicks if any.`
                );
              }}
              onMouseLeave={() => {
                lastCellRef.current = null;
                setTooltip(null);
              }}
              style={{
                display: "block",
                width: CELLS_W,
                height: cellsH,
                cursor: genes ? "crosshair" : "default",
              }}
            />
            {tooltip && (
              <div
                style={{
                  position: "absolute",
                  left: Math.min(tooltip.x, CELLS_W - 180),
                  top: Math.max(tooltip.y - 8, 0),
                  pointerEvents: "none",
                  background: "var(--color-surface-raised)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "var(--space-element) var(--space-inline)",
                  fontSize: "var(--text-label)",
                  fontFamily: "var(--font-code)",
                  lineHeight: "var(--leading-relaxed)",
                  boxShadow: "var(--shadow-raised)",
                  zIndex: "var(--z-dropdown)",
                  whiteSpace: "nowrap",
                }}
              >
                <div style={{ fontWeight: "var(--weight-semibold)", color: "var(--color-text)" }}>
                  {tooltip.symbol} — {tooltip.tissue}
                </div>
                <div>
                  Absolute Expression:{" "}
                  <strong>{tooltip.fpkm.toLocaleString()}</strong> FPKM
                </div>
                <div>
                  Specificity Z-Score:{" "}
                  <strong>{tooltip.zscore >= 0 ? "+" : ""}{tooltip.zscore.toFixed(2)}</strong>
                </div>
                <div style={{ color: "var(--color-text-muted)" }}>
                  Top: {tooltip.topTissue} (z={tooltip.maxZ >= 0 ? "+" : ""}{tooltip.maxZ.toFixed(2)})
                </div>
              </div>
            )}
          </div>
          {/* Legend */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-element)",
              paddingTop: "var(--space-3)",
            }}
          >
            <span
              style={{
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                color: "var(--color-text-muted)",
              }}
            >
              0
            </span>
            <div
              style={{
                width: 200,
                height: 10,
                background:
                  "linear-gradient(to right, hsl(220, 20%, 95%), hsl(228, 47%, 55%), hsl(235, 75%, 30%))",
                borderRadius: "var(--radius-sm)",
              }}
            />
            <span
              style={{
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                color: "var(--color-text-muted)",
              }}
            >
              Z-Score (tissue specificity)
            </span>
          </div>
        </div>

      </div>{/* end tab-group grid */}

      {/* Sticky canopy (controls) — right sidebar */}
      <div className="canopy" ref={canopyRef}>
        <div className="canopy__section">
          <div className="canopy__label">Focus Tissue</div>
          <select
            className="canopy__select"
            value={sortTissue ?? ""}
            onChange={(e) => {
              const tc = e.target.value ? e.target.value as TissueCode : null;
              setSortTissue(tc);
              if (tc) onAdvisorMessage(`User selected ${TISSUE_NAMES[tc]} (${tc}). What makes this tissue's regulatory landscape distinctive? Compare its super-enhancers, chromatin states, and methylation patterns to other tissues.`);
            }}
          >
            <option value="">All Tissues</option>
            {TC.map((tc) => (
              <option key={tc} value={tc}>{TISSUE_NAMES[tc]}</option>
            ))}
          </select>
        </div>

        <div className="canopy__section">
          <div className="canopy__label">Parameters</div>
          <div className="canopy__params">
            <span className="canopy__param-label">Gene Count</span>
            <input
              type="range" min={20} max={MAX_GENES} step={10}
              value={totalGenes}
              onChange={(e) => setTotalGenes(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={totalGenes} reserve={MAX_GENES} />

            <span className="canopy__param-label">Base Expression</span>
            <input
              type="range" min={1} max={4} step={0.1}
              value={exprFloorLog}
              onChange={(e) => setExprFloorLog(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={`${exprFloor.toLocaleString()} FPKM`} reserve="10,000 FPKM" />

            <span className="canopy__param-label">Tissue Percentile</span>
            <input
              type="range" min={50} max={99} step={1}
              value={percentileMin}
              onChange={(e) => setPercentileMin(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={`p${percentileMin}`} reserve="p99" />
          </div>
        </div>

        <div className="canopy__section">
          <div className="canopy__label">Live Results</div>
          <StableCounter className="canopy__metric" value={`${genes?.length ?? "..."} genes`} reserve={`${MAX_ROWS} genes`} />
        </div>

        <p className="text-caption color-muted">
          Hover any cell for expression details. Click a cell to ask the advisor about it.
        </p>
      </div>

      </div>{/* end canvas-frame sidebar */}
    </div>
  );
}
