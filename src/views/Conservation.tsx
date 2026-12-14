import { useMemo, useState } from "react";
import { Page, PageHeader } from "../components/Page";
import { ScaleLegend, StaticLegend } from "../components/plot/Legend";
import { MatrixHeader } from "../components/plot/MatrixHeader";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { TISSUE_CODES, TISSUE_NAMES, tissueName } from "../data/study";
import type { QueryResult } from "../lib/db";
import { clamp, formatCount, formatShare, formatSigned } from "../lib/plot/scale";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { barsSpec, type BarMark } from "../plots/bars";
import { dumbbellSpec, type DumbbellDot } from "../plots/dumbbell";
import { matrixSpec, type MatrixCell } from "../plots/matrix";

const TISSUE_LIST = TISSUE_CODES.map((code) => `'${code}'`).join(", ");

// ── Expression breadth ──────────────────────────────────────────────

interface Category {
  name: string;
  genes: number;
}

const CATEGORY_SQL = "SELECT category, gene_count::DOUBLE AS genes FROM gene_categories ORDER BY gene_count DESC";

function decodeCategories(rows: QueryResult): Category[] {
  return rows.map((row) => ({ name: asString(row.category).replace(/-/g, " "), genes: asNumber(row.genes) }));
}

// ── Tissue-specific methylation ─────────────────────────────────────

interface Methylation {
  tissue: string;
  hypo: number;
  hyper: number;
}

// The source table is a spreadsheet export: it also holds a shared
// cortex+cerebellum row, a totals row of formula text and a coverage row.
// Asking for the eleven tissues by code leaves all three out.
const METHYLATION_SQL = `
  SELECT tissue_code,
         TRY_CAST(hypo_100bp AS DOUBLE) AS hypo,
         TRY_CAST(hyper_100bp AS DOUBLE) AS hyper
  FROM tsdmr_stats
  WHERE tissue_code IN (${TISSUE_LIST})
  ORDER BY hypo + hyper DESC`;

function decodeMethylation(rows: QueryResult): Methylation[] {
  return rows.map((row) => ({ tissue: asString(row.tissue_code), hypo: asNumber(row.hypo), hyper: asNumber(row.hyper) }));
}

// ── Tissue-specific gene clusters ───────────────────────────────────

interface ClusterCell {
  cluster: number;
  tissue: string;
  /** Mean within-gene z-score of the cluster's genes in this tissue. */
  meanZ: number;
  genes: number;
}

// Each gene's log expression is z-scored across the eleven tissues first,
// so a cluster's row shows where its genes stand out, not which tissue has
// the highest raw counts.
const CLUSTER_SQL = `
  WITH long AS (
    SELECT e.gene_id, t.k_cluster,
      UNNEST([${TISSUE_LIST}]) AS tissue_code,
      UNNEST([${TISSUE_CODES.map((code) => `LOG2(e."${code}" + 1)`).join(", ")}]) AS level
    FROM expression_wide e
    JOIN tissue_specific_genes t ON t.GeneID = e.gene_id
  ),
  scored AS (
    SELECT gene_id, k_cluster, tissue_code,
      (level - AVG(level) OVER (PARTITION BY gene_id))
        / NULLIF(STDDEV_SAMP(level) OVER (PARTITION BY gene_id), 0) AS z
    FROM long
  )
  SELECT k_cluster::DOUBLE AS cluster, tissue_code,
         AVG(z)::DOUBLE AS mean_z, COUNT(DISTINCT gene_id)::DOUBLE AS genes
  FROM scored
  GROUP BY k_cluster, tissue_code`;

function decodeClusters(rows: QueryResult): ClusterCell[] {
  return rows.map((row) => ({
    cluster: asNumber(row.cluster),
    tissue: asString(row.tissue_code),
    meanZ: asNumber(row.mean_z),
    genes: asNumber(row.genes),
  }));
}

/** The z-score at each end of the diverging scale. Values past it clamp. */
const Z_LIMIT = 2;
const MATRIX_GUTTER = 96;
const MATRIX_PAD_RIGHT = 64;
const BAR_GUTTER = 132;

const COUNT_SQL = `
  SELECT
    (SELECT COUNT(*) FROM tissue_specific_genes)::DOUBLE AS tissue_specific,
    (SELECT COUNT(*) FROM species_specific_genes)::DOUBLE AS species_specific`;

// ── View ────────────────────────────────────────────────────────────

interface ConservationProps {
  onAsk: (text: string) => void;
}

export function Conservation({ onAsk }: ConservationProps) {
  const [activeColumn, setActiveColumn] = useState(-1);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedTissue, setSelectedTissue] = useState<string | null>(null);
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number } | null>(null);

  const categoriesQuery = useQuery(CATEGORY_SQL, decodeCategories);
  const methylationQuery = useQuery(METHYLATION_SQL, decodeMethylation);
  const clustersQuery = useQuery(CLUSTER_SQL, decodeClusters);
  const countsQuery = useQuery(COUNT_SQL);

  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);
  const methylation = useMemo(() => methylationQuery.data ?? [], [methylationQuery.data]);
  const clusterCells = useMemo(() => clustersQuery.data ?? [], [clustersQuery.data]);

  const totalGenes = categories.reduce((sum, category) => sum + category.genes, 0);
  const totalRegions = methylation.reduce((sum, row) => sum + row.hypo + row.hyper, 0);
  const counts = countsQuery.data?.[0];

  // ── Expression breadth ──

  const categoryRows = useMemo(
    () => categories.map((category) => ({ key: category.name, label: category.name, value: category.genes, endLabel: formatCount(category.genes) })),
    [categories],
  );
  const categorySpec = barsSpec({ rows: categoryRows, gutter: BAR_GUTTER, selectedKey: selectedCategory });

  function categoryTooltip(mark: BarMark): TooltipData {
    return {
      title: mark.row.label,
      rows: [
        { label: "Genes", value: formatCount(mark.row.value), series: "data" },
        { label: "Of all genes", value: formatShare(totalGenes > 0 ? mark.row.value / totalGenes : 0) },
      ],
    };
  }

  function selectCategory(mark: BarMark): void {
    setSelectedCategory(mark.key);
    onAsk(
      `${formatCount(mark.row.value)} genes (${formatShare(totalGenes > 0 ? mark.row.value / totalGenes : 0)} of ${formatCount(totalGenes)}) ` +
        `fall in the "${mark.row.label}" expression category. What defines this category, what kinds of genes land in it, ` +
        `and how does its size compare with what is seen in human and mouse tissue atlases?`,
    );
  }

  const categoryTable: TableTwin<Category> = {
    caption: "Number of genes in each expression category",
    rowKey: (category) => category.name,
    rows: categories,
    columns: [
      { key: "name", label: "Category", value: (category) => category.name },
      { key: "genes", label: "Genes", numeric: true, value: (category) => category.genes, render: (category) => formatCount(category.genes) },
      {
        key: "share",
        label: "Of all genes",
        numeric: true,
        value: (category) => category.genes / (totalGenes || 1),
        render: (category) => formatShare(category.genes / (totalGenes || 1)),
      },
    ],
  };

  // ── Methylation ──

  const methylationRows = useMemo(
    () => methylation.map((row) => ({ key: row.tissue, label: tissueName(row.tissue), low: row.hypo, high: row.hyper })),
    [methylation],
  );
  const methylationSpec = dumbbellSpec({ rows: methylationRows, gutter: BAR_GUTTER, selectedKey: selectedTissue });

  function methylationTooltip(dot: DumbbellDot): TooltipData | null {
    const row = methylation[dot.row];
    if (!row) return null;
    return {
      title: tissueName(row.tissue),
      rows: [
        { label: "Hypomethylated", value: formatCount(row.hypo), series: "down", shape: "dot" },
        { label: "Hypermethylated", value: formatCount(row.hyper), series: "up", shape: "dot" },
      ],
    };
  }

  function selectMethylation(dot: DumbbellDot): void {
    const row = methylation[dot.row];
    if (!row) return;
    setSelectedTissue(row.tissue);
    onAsk(
      `${tissueName(row.tissue)} has ${formatCount(row.hypo)} hypomethylated and ${formatCount(row.hyper)} hypermethylated ` +
        `tissue-specific differentially methylated regions (TsDMRs, 100 bp). Why would this tissue lean that way, ` +
        `and which genes or regulatory elements do its TsDMRs sit near?`,
    );
  }

  const methylationTable: TableTwin<Methylation> = {
    caption: "Tissue-specific differentially methylated regions by tissue and direction",
    rowKey: (row) => row.tissue,
    rows: methylation,
    columns: [
      { key: "tissue", label: "Tissue", value: (row) => tissueName(row.tissue) },
      { key: "hypo", label: "Hypomethylated", numeric: true, value: (row) => row.hypo, render: (row) => formatCount(row.hypo) },
      { key: "hyper", label: "Hypermethylated", numeric: true, value: (row) => row.hyper, render: (row) => formatCount(row.hyper) },
    ],
  };

  // ── Gene clusters ──

  const clusterMatrix = useMemo(() => {
    const byCluster = new Map<number, Map<string, ClusterCell>>();
    for (const cell of clusterCells) {
      const row = byCluster.get(cell.cluster) ?? new Map<string, ClusterCell>();
      row.set(cell.tissue, cell);
      byCluster.set(cell.cluster, row);
    }
    // Order the clusters by the tissue they peak in, so the matrix reads
    // along its diagonal.
    const peak = (row: Map<string, ClusterCell>) => {
      let best = 0;
      TISSUE_CODES.forEach((code, index) => {
        if ((row.get(code)?.meanZ ?? -Infinity) > (row.get(TISSUE_CODES[best])?.meanZ ?? -Infinity)) best = index;
      });
      return best;
    };
    const clusters = [...byCluster.entries()]
      .map(([cluster, row]) => ({ cluster, row, peak: peak(row) }))
      .sort((a, b) => a.peak - b.peak || a.cluster - b.cluster);

    const values = new Float64Array(clusters.length * TISSUE_CODES.length).fill(0.5);
    clusters.forEach((entry, r) => {
      TISSUE_CODES.forEach((code, c) => {
        const z = entry.row.get(code)?.meanZ ?? 0;
        values[r * TISSUE_CODES.length + c] = (clamp(z, -Z_LIMIT, Z_LIMIT) + Z_LIMIT) / (2 * Z_LIMIT);
      });
    });
    return { clusters, values };
  }, [clusterCells]);

  const clusterLabels = clusterMatrix.clusters.map((entry) => `Cluster ${entry.cluster}`);
  const clusterSpec = matrixSpec({
    rowLabels: clusterLabels,
    cols: TISSUE_CODES.length,
    values: clusterMatrix.values,
    ramp: "div",
    gutter: MATRIX_GUTTER,
    padRight: MATRIX_PAD_RIGHT,
    rowHeight: 28,
    selected: selectedCell,
  });

  function clusterAt(cell: MatrixCell): { cluster: number; tissue: string; cell: ClusterCell | undefined } | null {
    const entry = clusterMatrix.clusters[cell.row];
    if (!entry) return null;
    const tissue = TISSUE_CODES[cell.col];
    return { cluster: entry.cluster, tissue, cell: entry.row.get(tissue) };
  }

  function clusterTooltip(cell: MatrixCell): TooltipData | null {
    const hit = clusterAt(cell);
    if (!hit || !hit.cell) return null;
    return {
      title: `Cluster ${hit.cluster} in ${tissueName(hit.tissue)}`,
      rows: [
        { label: "Mean z-score", value: formatSigned(hit.cell.meanZ) },
        { label: "Genes in cluster", value: formatCount(hit.cell.genes) },
      ],
    };
  }

  function selectCluster(cell: MatrixCell): void {
    const hit = clusterAt(cell);
    if (!hit || !hit.cell) return;
    setSelectedCell({ row: cell.row, col: cell.col });
    onAsk(
      `Tissue-specific gene cluster ${hit.cluster} (${formatCount(hit.cell.genes)} genes) has a mean expression z-score of ` +
        `${formatSigned(hit.cell.meanZ)} in ${tissueName(hit.tissue)}. Which tissue does this cluster characterize, ` +
        `what are its most representative genes, and what biology do they share?`,
    );
  }

  const clusterTable: TableTwin<ClusterCell> = {
    caption: "Mean expression z-score of each tissue-specific gene cluster in each tissue",
    rowKey: (cell) => `${cell.cluster}|${cell.tissue}`,
    rows: clusterCells,
    columns: [
      { key: "cluster", label: "Cluster", numeric: true, value: (cell) => cell.cluster },
      { key: "tissue", label: "Tissue", value: (cell) => tissueName(cell.tissue) },
      { key: "z", label: "Mean z", numeric: true, value: (cell) => cell.meanZ, render: (cell) => formatSigned(cell.meanZ) },
      { key: "genes", label: "Genes", numeric: true, value: (cell) => cell.genes, render: (cell) => formatCount(cell.genes) },
    ],
  };

  const tissueSpecific = counts ? formatCount(asNumber(counts.tissue_specific)) : "…";
  const speciesSpecific = counts ? formatCount(asNumber(counts.species_specific)) : "…";
  const regions = methylationQuery.data ? formatCount(totalRegions) : "…";

  return (
    <Page>
      <PageHeader
        title="Conservation"
        lede="This page has three plots. The first counts the genes in each expression category, the second counts the differentially methylated regions in each tissue, and the third shows how strongly each cluster of tissue-specific genes is expressed in each tissue. Clicking a bar, a dot or a cell asks the advisor about that value."
        stats={[
          { label: "Tissue-specific genes", value: tissueSpecific, reserve: "2,410" },
          { label: "Species-specific genes", value: speciesSpecific, reserve: "3,370" },
          { label: "Tissue-specific methylated regions", value: regions, reserve: "20,330" },
        ]}
      />
      <div className="split">
        <PlotCard
          title="Genes by expression category"
          subtitle="Each bar counts the genes that the study assigned to one expression category."
          table={categoryTable}
          error={categoriesQuery.error}
        >
          <Plot
            spec={categorySpec}
            layoutDeps={[categoryRows]}
            paintDeps={[selectedCategory]}
            label="Bar chart of gene counts by expression category. Use the arrow keys to read values."
            tooltip={categoryTooltip}
            onSelect={selectCategory}
          />
        </PlotCard>
        <PlotCard
          title="Differentially methylated regions by tissue"
          subtitle="Each tissue has one dot for its hypomethylated regions and one for its hypermethylated regions. The axis is logarithmic."
          table={methylationTable}
          error={methylationQuery.error}
          footer={
            <StaticLegend
              label="Direction of methylation"
              entries={[
                { key: "hypo", label: "Hypomethylated", series: "down", shape: "dot" },
                { key: "hyper", label: "Hypermethylated", series: "up", shape: "dot" },
              ]}
            />
          }
        >
          <Plot
            spec={methylationSpec}
            layoutDeps={[methylationRows]}
            paintDeps={[selectedTissue]}
            label="Dot plot of differentially methylated region counts by tissue. Use the arrow keys to read values."
            tooltip={methylationTooltip}
            onSelect={selectMethylation}
          />
        </PlotCard>
      </div>
      <PlotCard
        title="Gene cluster expression by tissue"
        subtitle="Each row is one of the 12 clusters of tissue-specific genes and each column is a tissue. A red cell means the cluster's genes are expressed above their own average in that tissue, and a blue cell means they are expressed below it."
        table={clusterTable}
        error={clustersQuery.error}
        footer={<ScaleLegend ramp="div" low={formatSigned(-Z_LIMIT, 0)} high={formatSigned(Z_LIMIT, 0)} caption="Mean within-gene z-score" />}
      >
        <Plot
          spec={clusterSpec}
          layoutDeps={[clusterMatrix]}
          paintDeps={[selectedCell]}
          label="Matrix of gene cluster expression by tissue. Use the arrow keys to read values."
          tooltip={clusterTooltip}
          onSelect={selectCluster}
          onActiveChange={(cell) => setActiveColumn(cell ? cell.col : -1)}
          header={
            <MatrixHeader
              labels={TISSUE_CODES.map((code) => TISSUE_NAMES[code])}
              gutter={MATRIX_GUTTER}
              padRight={MATRIX_PAD_RIGHT}
              activeIndex={activeColumn}
            />
          }
        />
      </PlotCard>
    </Page>
  );
}
