import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { PageHeader, Page } from "../components/Page";
import { ScaleLegend } from "../components/plot/Legend";
import { MatrixHeader } from "../components/plot/MatrixHeader";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { Button, RangeField, ReadoutField, Segmented, SelectField } from "../components/ui/controls";
import { logRange } from "../data/profile";
import { isTissueCode, STUDY_STATS, TISSUE_CODES, TISSUE_NAMES, tissueName, type TissueCode } from "../data/study";
import type { QueryResult } from "../lib/db";
import { formatCount, formatSigned } from "../lib/plot/scale";
import { navigate } from "../lib/router";
import { asNumber, asString } from "../lib/rows";
import { useNarration } from "../lib/useNarration";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";
import { matrixSpec, type MatrixCell } from "../plots/matrix";

// ── Geometry ────────────────────────────────────────────────────────

const TC = TISSUE_CODES;
const COLS = TC.length;
const MAX_GENES = 200;
const GUTTER = 116;
const PAD_RIGHT = 64;
const ROW_HEIGHT = 20;
const CORRELATION_CELL_MAX = 52;

// ── Expression scale: log2(FPKM + 1) ────────────────────────────────

const LOG_FPKM_MAX = Math.ceil(logRange("expression_wide", [...TC])[1]);

// ── Data ────────────────────────────────────────────────────────────

interface Gene {
  geneId: string;
  symbol: string;
  topTissue: string;
  maxZ: number;
  /** FPKM per tissue, in TISSUE_CODES order. */
  fpkm: number[];
  /** Specificity z-score per tissue, in TISSUE_CODES order. */
  z: number[];
}

function decodeGenes(rows: QueryResult): Gene[] {
  return rows.map((row) => ({
    geneId: asString(row.gene_id),
    symbol: asString(row.symbol),
    topTissue: asString(row.top_tissue),
    maxZ: asNumber(row.max_z),
    fpkm: TC.map((tissue) => asNumber(row[tissue])),
    z: TC.map((tissue) => asNumber(row[`z_${tissue}`])),
  }));
}

// ── SQL ─────────────────────────────────────────────────────────────

const RAW_COLS = TC.map((t) => `"${t}"`).join(", ");
const LOG_COLS = TC.map((t) => `LOG2("${t}" + 1) AS l_${t}`).join(", ");
const LOG_SUM = TC.map((t) => `l_${t}`).join(" + ");
const VAR_TERMS = TC.map((t) => `POWER(l_${t} - mu, 2)`).join(" + ");
const Z_COLS = TC.map((t) => `(l_${t} - mu) / NULLIF(sigma, 0) AS z_${t}`).join(",\n    ");
const Z_GREATEST = `GREATEST(${TC.map((t) => `z_${t}`).join(", ")})`;
const TOP_CASE = TC.map((t) => `WHEN z_${t} = max_z THEN '${t}'`).join(" ");

/**
 * The genes most specific to one tissue: z-score each gene's log expression
 * across the eleven tissues, keep those whose best tissue also ranks them at
 * or above `percentileMin` among that tissue's genes, strongest first.
 */
function buildSQL(exprFloor: number, percentileMin: number, totalGenes: number, focus: TissueCode | null): string {
  const focusClause = focus ? `AND wt.top_tissue = '${focus}'` : "";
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
      SELECT *, SQRT((${VAR_TERMS}) / ${COLS - 1}.0) AS sigma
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
      WHERE gp.percentile >= ${percentileMin / 100} ${focusClause}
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

// ── Ordering: greedy nearest neighbour, for rows and columns ────────

function nearestNeighbourOrder(vectors: number[][]): number[] {
  if (vectors.length <= 1) return vectors.map((_, i) => i);

  const distance = (a: number[], b: number[]) => {
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
    return sum;
  };

  const used = new Set<number>([0]);
  const order = [0];
  let current = 0;
  while (order.length < vectors.length) {
    let best = -1;
    let bestDistance = Infinity;
    for (let i = 0; i < vectors.length; i++) {
      if (used.has(i)) continue;
      const d = distance(vectors[current], vectors[i]);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    }
    order.push(best);
    used.add(best);
    current = best;
  }
  return order;
}

// ── Tissue correlation ──────────────────────────────────────────────

interface TissuePair {
  a: TissueCode;
  b: TissueCode;
  r: number;
}

interface Correlation {
  /** Tissue index for each matrix row and column. */
  rowOrder: number[];
  colOrder: number[];
  /** Pearson r between tissues i and j. Empty until there are genes to correlate. */
  matrix: number[][];
  /** Every tissue pair once, most correlated first. */
  pairs: TissuePair[];
}

const IDENTITY = TC.map((_, i) => i);

function pearson(a: number[], b: number[]): number {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const meanA = mean(a);
  const meanB = mean(b);
  let numerator = 0;
  let squaresA = 0;
  let squaresB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - meanA;
    const y = b[i] - meanB;
    numerator += x * y;
    squaresA += x * x;
    squaresB += y * y;
  }
  return squaresA > 0 && squaresB > 0 ? numerator / Math.sqrt(squaresA * squaresB) : 0;
}

function correlate(genes: Gene[]): Correlation {
  if (genes.length < 3) {
    return { rowOrder: [...IDENTITY], colOrder: [...IDENTITY].reverse(), matrix: [], pairs: [] };
  }

  const vectors = TC.map((_, tissue) => genes.map((gene) => gene.z[tissue]));
  const matrix: number[][] = TC.map(() => new Array<number>(COLS).fill(0));
  const pairs: TissuePair[] = [];
  for (let i = 0; i < COLS; i++) {
    matrix[i][i] = 1;
    for (let j = 0; j < i; j++) {
      const r = pearson(vectors[i], vectors[j]);
      matrix[i][j] = r;
      matrix[j][i] = r;
      pairs.push({ a: TC[i], b: TC[j], r });
    }
  }
  pairs.sort((x, y) => y.r - x.r);

  // Similar tissues sit together. Columns run in the reverse of rows, so the
  // matrix is a triangle with each pair drawn once.
  const order = nearestNeighbourOrder(matrix);
  return { rowOrder: order, colOrder: [...order].reverse(), matrix, pairs };
}

/** The upper-left triangle: each tissue pair once, and no tissue against itself. */
function correlationMask(row: number, col: number): boolean {
  return col + row < COLS - 1;
}

// ── Advisor narration ───────────────────────────────────────────────
// Every signal worth narrating (a parameter change, a new result) funnels
// through one reducer. One effect drains it once the sliders are at rest.

interface Params {
  focus: TissueCode | null;
  exprFloor: number;
  percentileMin: number;
  totalGenes: number;
  resultCount: number;
}

interface Narrator {
  previous: Params | null;
  pendingDiff: string;
  hasInteracted: boolean;
  lastNarrated: string;
}

type NarratorAction = { type: "PARAMS"; params: Params } | { type: "NARRATED"; results: string };

function narratorReducer(state: Narrator, action: NarratorAction): Narrator {
  if (action.type === "NARRATED") return { ...state, pendingDiff: "", lastNarrated: action.results };

  const current = action.params;
  const previous = state.previous;
  if (!previous) return { ...state, previous: current };

  const changes: string[] = [];
  if (previous.focus !== current.focus) {
    changes.push(`Switched focus to ${current.focus ? TISSUE_NAMES[current.focus] : "all tissues"}`);
  }
  if (previous.totalGenes !== current.totalGenes) {
    changes.push(current.totalGenes > previous.totalGenes ? "Showing more genes" : "Showing fewer genes");
  }
  if (previous.exprFloor !== current.exprFloor) {
    changes.push(current.exprFloor > previous.exprFloor ? "Raised expression floor" : "Lowered expression floor");
  }
  if (previous.percentileMin !== current.percentileMin) {
    changes.push(current.percentileMin > previous.percentileMin ? "Tightened tissue specificity" : "Relaxed tissue specificity");
  }
  if (previous.resultCount !== current.resultCount && previous.resultCount > 0) {
    changes.push(`Now ${current.resultCount} genes visible`);
  }

  return {
    ...state,
    previous: current,
    pendingDiff: changes.length > 0 ? changes.join("\n") : state.pendingDiff,
    hasInteracted: state.hasInteracted || changes.length > 0,
  };
}

// ── View ────────────────────────────────────────────────────────────

const TABS = [
  { value: "correlation", label: "Tissue correlation" },
  { value: "expression", label: "Gene expression" },
] as const;

type Tab = (typeof TABS)[number]["value"];

const FOCUS_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "All tissues" },
  ...TC.map((tissue) => ({ value: tissue, label: TISSUE_NAMES[tissue] })),
];

interface Selection {
  tab: Tab;
  row: number;
  col: number;
}

interface ExpressionProps {
  onAsk: (text: string) => void;
}

export function Expression({ onAsk }: ExpressionProps) {
  const narration = useNarration(
    "expression_wide",
    "RNA-seq gene expression across 11 dog tissues. The heatmap shows genes ranked by tissue-specificity z-score.",
  );

  const [tab, setTab] = useViewState<Tab>("expression.tab", "correlation");
  const [focus, setFocus] = useViewState<TissueCode | null>("expression.focus", null);
  const [totalGenes, setTotalGenes] = useViewState("expression.genes", 80);
  const [exprFloorLog, setExprFloorLog] = useViewState("expression.floor", 2.0);
  const [percentileMin, setPercentileMin] = useViewState("expression.percentile", 90);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [activeColumn, setActiveColumn] = useState(-1);

  const exprFloor = Math.round(Math.pow(10, exprFloorLog));

  // The advisor is not told about a slider until it has been at rest for a
  // moment: a drag passes through many values and only the last one matters.
  const [slidersAtRest, setSlidersAtRest] = useState(true);
  const restTimer = useRef(0);
  const onSliderStart = useCallback(() => {
    window.clearTimeout(restTimer.current);
    setSlidersAtRest(false);
  }, []);
  const onSliderCommit = useCallback(() => {
    window.clearTimeout(restTimer.current);
    restTimer.current = window.setTimeout(() => setSlidersAtRest(true), 100);
  }, []);
  useEffect(() => () => window.clearTimeout(restTimer.current), []);

  // Debounced, so a drag does not send a query per tick.
  const sql = buildSQL(exprFloor, percentileMin, totalGenes, focus);
  const [debouncedSql, setDebouncedSql] = useState(sql);
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSql(sql), 100);
    return () => window.clearTimeout(id);
  }, [sql]);

  const { data, loading, error } = useQuery(debouncedSql, decodeGenes);
  const genes = useMemo(() => data ?? [], [data]);
  const hasData = data !== null;

  const correlation = useMemo(() => correlate(genes), [genes]);
  const { rowOrder, colOrder } = correlation;

  // Genes with similar profiles sit together, so the heatmap reads as blocks.
  const clustered = useMemo(() => {
    if (genes.length <= 2) return genes;
    return nearestNeighbourOrder(genes.map((gene) => gene.z)).map((index) => genes[index]);
  }, [genes]);

  // A selection names a row and a column, which mean something else once
  // the data underneath them changes.
  useEffect(() => setSelection(null), [genes, tab]);

  // ── Narration ──

  const [narrator, dispatchNarrator] = useReducer(narratorReducer, {
    previous: null,
    pendingDiff: "",
    hasInteracted: false,
    lastNarrated: "",
  });

  const resultCount = genes.length;
  useEffect(() => {
    dispatchNarrator({ type: "PARAMS", params: { focus, exprFloor, percentileMin, totalGenes, resultCount } });
  }, [focus, exprFloor, percentileMin, totalGenes, resultCount]);

  useEffect(() => {
    if (!slidersAtRest || !narrator.hasInteracted || genes.length === 0 || loading) return;

    const perTissue = new Map<string, number>();
    for (const gene of genes) perTissue.set(gene.topTissue, (perTissue.get(gene.topTissue) ?? 0) + 1);
    const distribution = [...perTissue.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tissue, count]) => `${tissueName(tissue)}: ${count}`)
      .join(", ");

    const mostSpecific = [...genes]
      .sort((a, b) => b.maxZ - a.maxZ)
      .slice(0, 5)
      .map((gene) => {
        const name = gene.symbol.startsWith("ENSCAFG") ? `${gene.symbol} (uncharacterized)` : gene.symbol;
        return `${name} (${tissueName(gene.topTissue)}, z=${gene.maxZ.toFixed(1)})`;
      });

    const describe = (pair: TissuePair) => `${TISSUE_NAMES[pair.a]}–${TISSUE_NAMES[pair.b]}: r=${pair.r.toFixed(2)}`;
    const pairs = correlation.pairs;
    const correlationSummary =
      pairs.length > 0
        ? `Most correlated: ${pairs.slice(0, 3).map(describe).join(", ")}. Least correlated: ${pairs.slice(-3).reverse().map(describe).join(", ")}.`
        : "";

    const results = [
      `Heatmap: ${genes.length} genes (FPKM ≥${formatCount(exprFloor)}, ≥p${percentileMin}).`,
      `Tissue distribution: ${distribution}.`,
      `Most tissue-specific genes (by z-score): ${mostSpecific.join(", ")}.`,
      correlationSummary,
    ]
      .filter(Boolean)
      .join("\n");

    // The dispatch below makes this effect run again; this is what stops it.
    if (results === narrator.lastNarrated) return;
    onAsk(narrator.pendingDiff ? `${narrator.pendingDiff}\n\n${results}` : results);
    dispatchNarrator({ type: "NARRATED", results });
  }, [slidersAtRest, narrator, genes, loading, correlation, exprFloor, percentileMin, onAsk]);

  // ── Plot inputs ──

  // Before the first answer the grid is drawn empty at the size it will
  // have, so nothing below it moves when the genes arrive.
  const rowCount = hasData ? clustered.length : totalGenes;

  const expressionValues = useMemo(() => {
    const values = new Float64Array(rowCount * COLS);
    clustered.forEach((gene, row) => {
      colOrder.forEach((tissue, col) => {
        values[row * COLS + col] = Math.log2(gene.fpkm[tissue] + 1) / LOG_FPKM_MAX;
      });
    });
    return values;
  }, [clustered, colOrder, rowCount]);

  const expressionLabels = useMemo(() => {
    const labels = new Array<string>(rowCount).fill("");
    clustered.forEach((gene, row) => {
      labels[row] = gene.symbol;
    });
    return labels;
  }, [clustered, rowCount]);

  const correlationValues = useMemo(() => {
    // 0.5 is the neutral middle of the diverging ramp: no correlation.
    const values = new Float64Array(COLS * COLS).fill(0.5);
    if (correlation.matrix.length === 0) return values;
    rowOrder.forEach((tissueRow, row) => {
      colOrder.forEach((tissueCol, col) => {
        values[row * COLS + col] = (correlation.matrix[tissueRow][tissueCol] + 1) / 2;
      });
    });
    return values;
  }, [correlation, rowOrder, colOrder]);

  const columnLabels = colOrder.map((tissue) => TISSUE_NAMES[TC[tissue]]);
  const selected = selection && selection.tab === tab ? { row: selection.row, col: selection.col } : null;

  const expressionSpec = matrixSpec({
    rowLabels: expressionLabels,
    cols: COLS,
    values: expressionValues,
    ramp: "seq",
    gutter: GUTTER,
    padRight: PAD_RIGHT,
    rowHeight: ROW_HEIGHT,
    selected,
  });

  const correlationSpec = matrixSpec({
    rowLabels: rowOrder.map((tissue) => TISSUE_NAMES[TC[tissue]]),
    cols: COLS,
    values: correlationValues,
    ramp: "div",
    gutter: GUTTER,
    padRight: PAD_RIGHT,
    rowHeight: "square",
    cellMax: CORRELATION_CELL_MAX,
    mask: correlationMask,
    selected,
  });

  // ── Cell readers ──

  function geneAt(cell: MatrixCell): { gene: Gene; tissue: number } | null {
    const gene = clustered[cell.row];
    return gene ? { gene, tissue: colOrder[cell.col] } : null;
  }

  function pairAt(cell: MatrixCell): { rowTissue: TissueCode; colTissue: TissueCode; r: number } | null {
    if (correlation.matrix.length === 0) return null;
    const rowTissue = rowOrder[cell.row];
    const colTissue = colOrder[cell.col];
    return { rowTissue: TC[rowTissue], colTissue: TC[colTissue], r: correlation.matrix[rowTissue][colTissue] };
  }

  function expressionTooltip(cell: MatrixCell): TooltipData | null {
    const hit = geneAt(cell);
    if (!hit) return null;
    const { gene, tissue } = hit;
    return {
      title: `${gene.symbol} in ${TISSUE_NAMES[TC[tissue]]}`,
      rows: [
        { label: "Expression", value: `${formatCount(gene.fpkm[tissue])} FPKM` },
        { label: "Specificity z", value: formatSigned(gene.z[tissue]) },
      ],
      note: `This gene is most specific to ${tissueName(gene.topTissue)}, with z ${formatSigned(gene.maxZ)} there.`,
    };
  }

  function correlationTooltip(cell: MatrixCell): TooltipData | null {
    const pair = pairAt(cell);
    if (!pair) return null;
    return {
      title: `${TISSUE_NAMES[pair.rowTissue]} and ${TISSUE_NAMES[pair.colTissue]}`,
      rows: [{ label: "Pearson r", value: formatSigned(pair.r) }],
      note: `The correlation is computed over the ${genes.length} genes shown.`,
    };
  }

  function selectGene(cell: MatrixCell): void {
    const hit = geneAt(cell);
    if (!hit) return;
    const { gene, tissue } = hit;
    setSelection({ tab: "expression", row: cell.row, col: cell.col });
    const profile = TC.map((code, index) => `${TISSUE_NAMES[code]}: ${formatCount(gene.fpkm[index])} FPKM`).join(", ");
    const uncharacterized = gene.symbol.startsWith("ENSCAFG") ? " (no known gene name, uncharacterized in dogs)" : "";
    onAsk(
      `Look at ${gene.symbol}${uncharacterized}.\n` +
        `Expression across all tissues: ${profile}.\n` +
        `Top tissue: ${tissueName(gene.topTissue)} (z=${gene.maxZ.toFixed(1)}). ` +
        `Tissue of interest: ${TISSUE_NAMES[TC[tissue]]} (${formatCount(gene.fpkm[tissue])} FPKM, z=${gene.z[tissue].toFixed(1)}).\n` +
        `Explain what this pattern means biologically. Compare to previous findings if any.`,
    );
  }

  function selectPair(cell: MatrixCell): void {
    const pair = pairAt(cell);
    if (!pair) return;
    setSelection({ tab: "correlation", row: cell.row, col: cell.col });
    const tone = pair.r > 0.5 ? "so similar" : pair.r < 0 ? "anti-correlated" : "weakly correlated";
    onAsk(
      `${TISSUE_NAMES[pair.rowTissue]} × ${TISSUE_NAMES[pair.colTissue]} shows r=${pair.r.toFixed(2)}. ` +
        `(Context: viewing a strict slice of ~${genes.length} highly tissue-specific markers, FPKM ≥${formatCount(exprFloor)}, ≥p${percentileMin}.) ` +
        `Broadly, why are these tissues ${tone}? Dig into shared or divergent biology: chromatin states, super-enhancers, methylation.`,
    );
  }

  function changeFocus(value: string): void {
    const next = isTissueCode(value) ? value : null;
    setFocus(next);
    if (next) {
      onAsk(
        `Focus tissue: ${TISSUE_NAMES[next]} (${next}). What makes this tissue's regulatory landscape distinctive? ` +
          `Compare its super-enhancers, chromatin states, and methylation patterns to other tissues.`,
      );
    }
  }

  // ── Selection readout ──

  const selectedGene = selection && selection.tab === "expression" && tab === "expression" ? clustered[selection.row] : undefined;
  const selectedTissue = selection ? colOrder[selection.col] : 0;
  const selectionName = selectedGene ? selectedGene.symbol : "";
  const selectionFacts = selectedGene
    ? [
        TISSUE_NAMES[TC[selectedTissue]],
        `${formatCount(selectedGene.fpkm[selectedTissue])} FPKM`,
        `z ${formatSigned(selectedGene.z[selectedTissue])}`,
      ]
    : [];
  const selectionHint = selectedGene ? "" : "Click a cell to ask the advisor about it.";
  const openLocus = () => {
    if (selectedGene) navigate("locus", { gene: selectedGene.geneId });
  };

  // ── Table twins ──

  const expressionTable: TableTwin<Gene> = {
    caption: "Expression in FPKM for each gene shown, by tissue",
    rowKey: (gene) => gene.geneId,
    rows: clustered,
    columns: [
      { key: "symbol", label: "Gene", value: (gene) => gene.symbol },
      { key: "top", label: "Top tissue", value: (gene) => tissueName(gene.topTissue) },
      { key: "z", label: "Max z", numeric: true, value: (gene) => gene.maxZ, render: (gene) => gene.maxZ.toFixed(2) },
      ...TC.map((tissue, index) => ({
        key: tissue,
        label: tissue,
        numeric: true,
        value: (gene: Gene) => gene.fpkm[index],
        render: (gene: Gene) => formatCount(gene.fpkm[index]),
      })),
    ],
  };

  const correlationTable: TableTwin<TissuePair> = {
    caption: "Pearson correlation between each pair of tissues",
    rowKey: (pair) => `${pair.a}-${pair.b}`,
    rows: correlation.pairs,
    columns: [
      { key: "a", label: "Tissue", value: (pair) => TISSUE_NAMES[pair.a] },
      { key: "b", label: "Tissue", value: (pair) => TISSUE_NAMES[pair.b] },
      { key: "r", label: "Pearson r", numeric: true, value: (pair) => pair.r, render: (pair) => formatSigned(pair.r) },
    ],
  };

  // ── Render ──

  const pending = loading && hasData;
  const shownCount = hasData ? String(genes.length) : "…";
  const tabs = <Segmented label="Plot" value={tab} options={TABS} onChange={setTab} />;
  const footer = (
    <div className="selection-bar">
      <div className="selection-bar__facts">
        <span className="selection-bar__name">{selectionName}</span>
        {selectionFacts.map((fact) => (
          <span key={fact} className="selection-bar__fact">{fact}</span>
        ))}
        <span className="selection-bar__hint">{selectionHint}</span>
      </div>
      <span className="ghost" data-awake={selectedGene !== undefined}>
        <Button variant="ghost" size="sm" onClick={openLocus}>Open in locus browser</Button>
      </span>
    </div>
  );

  const card =
    tab === "expression" ? (
      <PlotCard
        title="Tissue-specific genes"
        subtitle="Each row is a gene and each column is a tissue. A darker cell means higher expression."
        actions={tabs}
        table={expressionTable}
        footer={footer}
        error={error}
      >
        <Plot
          spec={expressionSpec}
          layoutDeps={[expressionValues, expressionLabels]}
          paintDeps={[selection]}
          label="Heatmap of gene expression by tissue. Use the arrow keys to read values."
          tooltip={expressionTooltip}
          onSelect={selectGene}
          onActiveChange={(cell) => setActiveColumn(cell ? cell.col : -1)}
          pending={pending}
          header={<MatrixHeader labels={columnLabels} gutter={GUTTER} padRight={PAD_RIGHT} activeIndex={activeColumn} />}
        />
      </PlotCard>
    ) : (
      <PlotCard
        title="Correlation between tissues"
        subtitle="Each cell is the Pearson correlation between two tissues, computed over the genes shown."
        actions={tabs}
        table={correlationTable}
        footer={footer}
        error={error}
      >
        <Plot
          spec={correlationSpec}
          layoutDeps={[correlationValues, rowOrder]}
          paintDeps={[selection]}
          label="Matrix of expression correlation between tissues. Use the arrow keys to read values."
          tooltip={correlationTooltip}
          onSelect={selectPair}
          onActiveChange={(cell) => setActiveColumn(cell ? cell.col : -1)}
          pending={pending}
          header={
            <MatrixHeader
              labels={columnLabels}
              gutter={GUTTER}
              padRight={PAD_RIGHT}
              cellMax={CORRELATION_CELL_MAX}
              activeIndex={activeColumn}
            />
          }
        />
      </PlotCard>
    );

  const scale =
    tab === "expression" ? (
      <ScaleLegend ramp="seq" low="0" high={String(LOG_FPKM_MAX)} caption="log2(FPKM + 1)" />
    ) : (
      <ScaleLegend ramp="div" low="-1" high="+1" caption="Pearson r" />
    );

  const narrationLabel = narration.loading ? "Claude is writing…" : "Ask Claude to describe this table";
  const lede = narration.text
    ? narration.text
    : "This page plots RNA-seq expression for the genes that are most specific to one dog tissue. The controls on the right set how many genes are shown and how strict the filter is. Clicking a cell asks the advisor about it, and changing a control tells the advisor what changed.";

  return (
    <Page>
      <PageHeader
        title="Expression"
        lede={lede}
        stats={[
          { label: "Genes quantified", value: formatCount(STUDY_STATS.genesProfiled), reserve: "24,644" },
          { label: "Tissues profiled", value: String(STUDY_STATS.tissues), reserve: "11" },
          { label: "Genes shown", value: shownCount, reserve: String(MAX_GENES) },
        ]}
      />
      <div className="workbench">
        {card}
        <aside className="card stack workbench__rail" aria-label="Plot controls">
          {scale}
          <SelectField label="Focus tissue" value={focus ?? ""} options={FOCUS_OPTIONS} onChange={changeFocus} />
          <RangeField
            label="Number of genes"
            min={20}
            max={MAX_GENES}
            step={10}
            value={totalGenes}
            display={String(totalGenes)}
            reserve={String(MAX_GENES)}
            onChange={setTotalGenes}
            onStart={onSliderStart}
            onCommit={onSliderCommit}
          />
          <RangeField
            label="Minimum expression"
            min={1}
            max={4}
            step={0.1}
            value={exprFloorLog}
            display={`${formatCount(exprFloor)} FPKM`}
            reserve="10,000 FPKM"
            onChange={setExprFloorLog}
            onStart={onSliderStart}
            onCommit={onSliderCommit}
          />
          <RangeField
            label="Percentile in top tissue"
            min={50}
            max={99}
            step={1}
            value={percentileMin}
            display={`p${percentileMin}`}
            reserve="p99"
            onChange={setPercentileMin}
            onStart={onSliderStart}
            onCommit={onSliderCommit}
          />
          <ReadoutField label="Genes matching" value={shownCount} reserve={String(MAX_GENES)} />
          <Button variant="ghost" size="sm" disabled={narration.loading} onClick={narration.narrate}>
            {narrationLabel}
          </Button>
        </aside>
      </div>
    </Page>
  );
}
