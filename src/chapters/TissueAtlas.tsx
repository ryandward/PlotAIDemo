import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { StableCounter, TextSkeleton } from "stablekit.ts";
import { AnimatedGrid, CELL_STEP, formatSigned, Heatmap, type HeatmapControl, type HeatmapPanel } from "../components/Heatmap";
import { logRange } from "../data/profile";
import type { TissueCode } from "../data/study";
import { COL_LABEL_HEIGHT, STUDY_STATS, TISSUE_CODES, TISSUE_NAMES } from "../data/study";
import { divergingColor, heatmapColor } from "../lib/canvas";
import { useNarration } from "../lib/useNarration";
import { useQuery } from "../lib/useQuery";

// ── Geometry ──

const COLS = TISSUE_CODES.length;
const CELLS_W = COLS * CELL_STEP;
const TISSUE_LABEL_H = COL_LABEL_HEIGHT;
const MAX_GENES = 200;
const MAX_ROWS = MAX_GENES;
// Gene symbols are much shorter than ENSCAFG IDs; reserve for ~12 chars
const LONGEST_GENE_SYMBOL = "ENSEMBL_XXXX";

// ── Expression scale (log₂ FPKM) ──

const LOG_FPKM_RANGE = logRange("expression_wide", TISSUE_CODES as unknown as string[]);
const LOG_FPKM_MAX = Math.ceil(LOG_FPKM_RANGE[1]);


// ── Data types ──

interface GeneRow {
  gene_id: string;
  symbol: string;
  top_tissue: string;
  max_z: number;
  [key: string]: string | number;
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
    WITH base AS (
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
      f.gene_id, COALESCE(NULLIF(gn.gene_name, ''), NULLIF(gn.human_gene_name, '')) AS symbol,
      ${TC.map((t) => `f."${t}"`).join(", ")},
      ${TC.map((t) => `f.z_${t}`).join(", ")},
      f.max_z, f.top_tissue
    FROM filtered f
    JOIN gene_names gn ON f.gene_id = gn.gene_id
      AND (gn.gene_name IS NOT NULL AND gn.gene_name != ''
        OR gn.human_gene_name IS NOT NULL AND gn.human_gene_name != '')
    ORDER BY f.max_z DESC
    LIMIT ${totalGenes}`;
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
          const fpkm = Number(gene[tc]) || 0;
          const logVal = Math.log2(fpkm + 1);
          normalized.push(Math.max(0, Math.min(1, logVal / LOG_FPKM_MAX)));
        }
      }
      grid.setNormalized(normalized, genes.length);
    },
    startPulse: grid.startPulse,
    stopPulse: grid.stopPulse,
    flashCell: grid.flashCell,
    replay: grid.replay,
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
  const narration = useNarration("expression_wide", "RNA-seq gene expression across 11 dog tissues. The heatmap shows genes ranked by tissue-specificity z-score.");
  const [sortTissue, setSortTissue] = useState<TissueCode | null>(null);
  const [totalGenes, setTotalGenes] = useState(80);
  const [exprFloorLog, setExprFloorLog] = useState(2.0); // log10 → 100 FPKM
  const [percentileMin, setPercentileMin] = useState(90);
  // Clustered column order (debounced for smooth transitions)
  const defaultColOrder = TC.map((_, i) => i);
  const [colOrder, setColOrder] = useState(defaultColOrder);
  const colOrderRef = useRef(defaultColOrder);

  const exprFloor = Math.round(Math.pow(10, exprFloorLog));

  // Track whether any range slider is being dragged; gate advisor until idle 100ms after release
  const [sliderIdle, setSliderIdle] = useState(true);
  const idleTimerRef = useRef(0);
  const handleRangeStart = useCallback(() => {
    clearTimeout(idleTimerRef.current);
    setSliderIdle(false);
  }, []);
  const handleRangeEnd = useCallback(() => {
    clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => setSliderIdle(true), 100);
  }, []);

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

  // ── Advisor signal reducer ──
  // All narrator signals (param diffs, gene results, slider idle) funnel through
  // one reducer. A single effect reads accumulated state and fires onAdvisorMessage.

  interface ParamSnapshot {
    sortTissue: TissueCode | null;
    exprFloor: number;
    percentileMin: number;
    totalGenes: number;
    resultCount: number;
  }

  interface NarratorState {
    prevParams: ParamSnapshot | null;
    pendingDiff: string;
    hasInteracted: boolean;
    lastNarrated: string;
  }

  type NarratorAction =
    | { type: "PARAMS"; params: ParamSnapshot }
    | { type: "NARRATED"; results: string };

  const [narrator, dispatchNarrator] = useReducer(
    (state: NarratorState, action: NarratorAction): NarratorState => {
      switch (action.type) {
        case "PARAMS": {
          const curr = action.params;
          const prev = state.prevParams;
          if (!prev) return { ...state, prevParams: curr };

          const changes: string[] = [];
          if (prev.sortTissue !== curr.sortTissue) {
            changes.push(`Switched focus to ${curr.sortTissue ? TISSUE_NAMES[curr.sortTissue] : "All Tissues"}`);
          }
          if (prev.totalGenes !== curr.totalGenes) {
            changes.push(curr.totalGenes > prev.totalGenes ? "Showing more genes" : "Showing fewer genes");
          }
          if (prev.exprFloor !== curr.exprFloor) {
            changes.push(curr.exprFloor > prev.exprFloor ? "Raised expression floor" : "Lowered expression floor");
          }
          if (prev.percentileMin !== curr.percentileMin) {
            changes.push(curr.percentileMin > prev.percentileMin ? "Tightened tissue specificity" : "Relaxed tissue specificity");
          }
          if (prev.resultCount !== curr.resultCount && prev.resultCount > 0) {
            changes.push(`Now ${curr.resultCount} genes visible`);
          }

          return {
            ...state,
            prevParams: curr,
            pendingDiff: changes.length > 0 ? changes.join("\n") : state.pendingDiff,
            hasInteracted: state.hasInteracted || changes.length > 0,
          };
        }
        case "NARRATED":
          return { ...state, pendingDiff: "", lastNarrated: action.results };
      }
    },
    { prevParams: null, pendingDiff: "", hasInteracted: false, lastNarrated: "" },
  );

  // Feed param changes into the reducer
  const resultCount = genes?.length ?? 0;
  useEffect(() => {
    dispatchNarrator({ type: "PARAMS", params: { sortTissue, exprFloor, percentileMin, totalGenes, resultCount } });
  }, [sortTissue, exprFloor, percentileMin, totalGenes, resultCount]);

  // Single drain: fires advisor message when slider is idle + genes are ready
  useEffect(() => {
    if (!sliderIdle || !narrator.hasInteracted || !genes || genes.length === 0 || genesLoading) return;

    const tissueCounts: Record<string, number> = {};
    for (const g of genes) {
      tissueCounts[g.top_tissue as string] = (tissueCounts[g.top_tissue as string] || 0) + 1;
    }
    const distribution = Object.entries(tissueCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([tc, n]) => `${TISSUE_NAMES[tc as TissueCode] || tc}: ${n}`)
      .join(", ");

    const bySpecificity = [...genes].sort((a, b) => Number(b.max_z) - Number(a.max_z));
    const topSpecific = bySpecificity.slice(0, 5).map((g) => {
      const tissue = TISSUE_NAMES[g.top_tissue as TissueCode] || g.top_tissue;
      const name = g.symbol.startsWith("ENSCAFG") ? `${g.symbol} (uncharacterized)` : g.symbol;
      return `${name} (${tissue}, z=${Number(g.max_z).toFixed(1)})`;
    });

    const pairFmt = (p: { a: string; b: string; r: number }) =>
      `${TISSUE_NAMES[p.a as TissueCode]}–${TISSUE_NAMES[p.b as TissueCode]}: r=${p.r.toFixed(2)}`;
    const corSummary = corData.topPairs.length > 0
      ? `Most correlated: ${corData.topPairs.map(pairFmt).join(", ")}. Least correlated: ${corData.bottomPairs.map(pairFmt).join(", ")}.`
      : "";

    const results = [
      `Heatmap: ${genes.length} genes (FPKM ≥${exprFloor.toLocaleString()}, ≥p${percentileMin}).`,
      `Tissue distribution: ${distribution}.`,
      `Most tissue-specific genes (by z-score): ${topSpecific.join(", ")}.`,
      corSummary,
    ].filter(Boolean).join("\n");

    if (results === narrator.lastNarrated) return;

    onAdvisorMessage(narrator.pendingDiff ? `${narrator.pendingDiff}\n\n${results}` : results);
    dispatchNarrator({ type: "NARRATED", results });
    // ^ clears pendingDiff + updates lastNarrated atomically.
    // Next render: effect re-fires, but results === lastNarrated → bails.
  }, [sliderIdle, narrator, genes, genesLoading, corData, exprFloor, percentileMin, onAdvisorMessage]);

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


  const displayRows = genes?.length ?? (loading ? expectedRows : 0);
  const cellsH = displayRows * CELL_STEP;

  // ── Build panel specs ──

  const correlationPanel: HeatmapPanel = {
    tab: "correlation",
    canvasRef: corGrid.canvasRef,
    canvasWidth: CELLS_W,
    canvasHeight: CELLS_W,
    rowLabels: corData.rowOrder.map((ci) => ({
      key: TC[ci],
      label: TISSUE_NAMES[TC[ci]],
    })),
    mask: corMask,
    onCellHover: (row, col) => {
      if (corData.normalized.length === 0) return null;
      const corr = corData.normalized[row * COLS + col] * 2 - 1;
      const tRow = TISSUE_NAMES[TC[corData.rowOrder[row]]];
      const tCol = TISSUE_NAMES[TC[colOrder[col]]];
      return {
        title: `${tRow} × ${tCol}`,
        rows: [{ label: "Pearson r", value: formatSigned(corr) }],
      };
    },
    onCellClick: (row, col) => {
      corGrid.flashCell(row, col);
      if (corData.normalized.length === 0) return;
      const corr = corData.normalized[row * COLS + col] * 2 - 1;
      const tRow = TISSUE_NAMES[TC[corData.rowOrder[row]]];
      const tCol = TISSUE_NAMES[TC[colOrder[col]]];
      const tone = corr > 0.5 ? "so similar" : corr < 0 ? "anti-correlated" : "weakly correlated";
      onAdvisorMessage(
        `${tRow} × ${tCol} shows r=${corr.toFixed(2)}. ` +
        `(Context: viewing a strict slice of ~${genes?.length ?? "?"} highly tissue-specific markers, FPKM ≥${exprFloor.toLocaleString()}, ≥p${percentileMin}.) ` +
        `Broadly, why are these tissues ${tone}? Dig into shared or divergent biology — chromatin states, super-enhancers, methylation.`
      );
    },
    legend: { low: "-1", high: "+1", caption: "Pearson correlation", gradientClass: "heatmap-legend__gradient--div" },
    onBecomeActive: () => corGrid.replay(0.5),
    caption: (
      <p className="text-caption color-muted" style={{ paddingTop: "var(--space-3)" }}>
        Pearson correlation between tissues across <StableCounter value={genes?.length ?? "..."} reserve={MAX_GENES} /> filtered genes.
        Click a cell to ask the advisor. Adjust sliders to see how correlations shift.
      </p>
    ),
  };

  const rawPanel: HeatmapPanel = {
    tab: "raw",
    legend: { low: "0", high: String(LOG_FPKM_MAX), caption: "log₂(FPKM + 1)" },
    onBecomeActive: () => heatmap.replay(),
    canvasRef: heatmap.canvasRef,
    canvasWidth: CELLS_W,
    canvasHeight: cellsH,
    rowLabels: Array.from({ length: displayRows }, (_, i) => ({
      key: genes?.[i]?.gene_id ?? String(i),
      label: <TextSkeleton loading={!genes}>{genes?.[i]?.symbol}</TextSkeleton>,
    })),
    onCellHover: (row, col) => {
      if (!genes || row >= genes.length) return null;
      const gene = genes[row];
      const tissue = TC[colOrderRef.current[col]];
      const tissueName = TISSUE_NAMES[tissue];
      const fpkm = Number(gene[tissue]) || 0;
      const zscore = Number(gene[`z_${tissue}`]) || 0;
      const topTissue = TISSUE_NAMES[gene.top_tissue as TissueCode] || String(gene.top_tissue);
      const maxZ = Number(gene.max_z) || 0;
      return {
        title: `${gene.symbol} — ${tissueName}`,
        rows: [
          { label: "Absolute Expression", value: `${fpkm.toLocaleString()} FPKM` },
          { label: "Specificity Z-Score", value: formatSigned(zscore) },
        ],
        secondary: `Top: ${topTissue} (z=${formatSigned(maxZ)})`,
      };
    },
    onCellClick: (row, col) => {
      heatmap.flashCell(row, col);
      if (!genes || row >= genes.length) return;
      const gene = genes[row];
      const tissue = TC[colOrderRef.current[col]];
      const tissueName = TISSUE_NAMES[tissue];
      const fpkm = Number(gene[tissue]) || 0;
      const zscore = Number(gene[`z_${tissue}`]) || 0;
      const topTissue = TISSUE_NAMES[gene.top_tissue as TissueCode] || String(gene.top_tissue);
      const maxZ = Number(gene.max_z) || 0;
      const profile = TC.map((tc) => {
        const f = Number(gene[tc]) || 0;
        return `${TISSUE_NAMES[tc]}: ${f.toLocaleString()} FPKM`;
      }).join(", ");
      const isUncharacterized = String(gene.symbol).startsWith("ENSCAFG");
      onAdvisorMessage(
        `Look at ${gene.symbol}${isUncharacterized ? " (no known gene name — uncharacterized in dogs)" : ""}.\n` +
        `Expression across all tissues: ${profile}.\n` +
        `Top tissue: ${topTissue} (z=${maxZ.toFixed(1)}). ` +
        `Tissue of interest: ${tissueName} (${fpkm.toLocaleString()} FPKM, z=${zscore.toFixed(1)}).\n` +
        `Explain what this pattern means biologically. Compare to previous findings if any.`
      );
    },
  };

  // ── Build control specs ──

  const controls: HeatmapControl[] = [
    {
      type: "select",
      label: "Focus Tissue",
      value: sortTissue ?? "",
      options: [
        { value: "", label: "All Tissues" },
        ...TC.map((tc) => ({ value: tc, label: TISSUE_NAMES[tc] })),
      ],
      onChange: (val) => {
        const tc = val ? val as TissueCode : null;
        setSortTissue(tc);
        if (tc) onAdvisorMessage(`Focus tissue: ${TISSUE_NAMES[tc]} (${tc}). What makes this tissue's regulatory landscape distinctive? Compare its super-enhancers, chromatin states, and methylation patterns to other tissues.`);
      },
    },
    {
      type: "range", label: "Gene Count",
      min: 20, max: MAX_GENES, step: 10,
      value: totalGenes, display: String(totalGenes), reserve: String(MAX_GENES),
      onChange: setTotalGenes,
    },
    {
      type: "range", label: "Base Expression",
      min: 1, max: 4, step: 0.1,
      value: exprFloorLog, display: `${exprFloor.toLocaleString()} FPKM`, reserve: "10,000 FPKM",
      onChange: setExprFloorLog,
    },
    {
      type: "range", label: "Tissue Percentile",
      min: 50, max: 99, step: 1,
      value: percentileMin, display: `p${percentileMin}`, reserve: "p99",
      onChange: setPercentileMin,
    },
    {
      type: "metric", label: "Live Results",
      value: `${genes?.length ?? "..."} genes`, reserve: `${MAX_ROWS} genes`,
    },
  ];

  const summarizeButtonLabel = narration.loading
    ? "Summarizing..."
    : narration.text
      ? "Summarize again"
      : "Summarize this data";

  let narrationStatus: React.ReactNode = null;
  if (narration.text) {
    narrationStatus = <p>{narration.text}</p>;
  } else if (narration.loading) {
    narrationStatus = <p className="color-muted">Generating description...</p>;
  } else if (narration.error) {
    narrationStatus = <p className="error-text">{narration.error}</p>;
  }

  return (
      <Heatmap
        header={
          <div className="stack" style={{ "--stack-gap": "var(--space-block)" } as React.CSSProperties}>
            <div>
              <div className="cluster" style={{ justifyContent: "space-between" } as React.CSSProperties}>
                <h2>Expression</h2>
                <button className="button" disabled={narration.loading} onClick={narration.narrate}>
                  {summarizeButtonLabel}
                </button>
              </div>
              {narrationStatus}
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
                <StableCounter className="stat-value" value={genes?.length ?? "..."} reserve={MAX_GENES} />
                <div className="stat-label">Genes Shown</div>
              </div>
            </div>
          </div>
        }
        columns={colOrder.map((ci) => ({ key: TC[ci], label: TISSUE_NAMES[TC[ci]] }))}
        columnLabelHeight={TISSUE_LABEL_H}
        longestRowLabel={LONGEST_GENE_SYMBOL}
        loading={loading}
        panels={[correlationPanel, rawPanel]}
        controls={controls}
        hint="Hover any cell for expression details. Click a cell to ask the advisor about it."
        onRangeStart={handleRangeStart}
        onRangeEnd={handleRangeEnd}
      />
  );
}
