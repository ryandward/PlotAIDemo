import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { StableCounter, TextSkeleton } from "stablekit.ts";
import { Heatmap, AnimatedGrid, formatSigned, CELL_STEP, type HeatmapControl, type HeatmapPanel, type HeatmapTooltipData } from "../components/Heatmap";
import { TISSUE_CODES, TISSUE_NAMES, STUDY_STATS, COL_LABEL_HEIGHT } from "../data/study";
import { logRange } from "../data/profile";
import { useNarration } from "../lib/useNarration";
import type { TissueCode } from "../data/study";
import { heatmapColor, divergingColor } from "../lib/canvas";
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
    if (!sliderIdle) return; // wait until slider is released + 100ms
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
  }, [genes, genesLoading, corData, sliderIdle]);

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
      onAdvisorMessage(
        `${tRow} × ${tCol} expression correlation is r=${corr.toFixed(2)} ` +
        `(computed across ${genes?.length ?? "?"} genes with FPKM ≥ ${exprFloor.toLocaleString()} and tissue percentile ≥ ${percentileMin/100}).\n` +
        `Why are these tissues ${corr > 0.5 ? "so similar" : corr < 0 ? "anti-correlated" : "weakly correlated"} in their gene expression? ` +
        `What shared or divergent biology (chromatin states, super-enhancers, methylation) explains this?`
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

  return (
      <Heatmap
        header={
          <div className="stack" style={{ "--stack-gap": "var(--space-block)" } as React.CSSProperties}>
            <div>
              <div className="cluster" style={{ justifyContent: "space-between" } as React.CSSProperties}>
                <h2>Expression</h2>
                <button className="button" disabled={narration.loading || !!narration.text} onClick={narration.narrate}>
                  {narration.loading ? "Summarizing..." : "Summarize this data"}
                </button>
              </div>
              {narration.text ? (
                <p>{narration.text}</p>
              ) : narration.loading ? (
                <p className="color-muted">Generating description...</p>
              ) : null}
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
