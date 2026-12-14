import { useMemo } from "react";
import { Page, PageHeader } from "../components/Page";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { DataTable, type Column } from "../components/ui/DataTable";
import { Segmented } from "../components/ui/controls";
import { HISTONE_MARKS, STUDY_STATS, TISSUE_CODES, TISSUE_NAMES, tissueName } from "../data/study";
import type { QueryResult } from "../lib/db";
import { formatCompact, formatCount } from "../lib/plot/scale";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";
import { multiplesSpec, type MultiplesCell } from "../plots/multiples";

// ── Data ────────────────────────────────────────────────────────────

/** ChIP-seq QC for one mark in one tissue, pooled across its replicates. */
interface Pair {
  tissue: string;
  mark: string;
  peaks: number;
  width: number;
  reads: number;
  concordance: number;
  replicates: number;
}

const PAIRS_SQL = `
  SELECT
    tissue_code, histone_mark,
    AVG("num_peaks (pooled_optimal)")::DOUBLE AS peaks,
    AVG("mean_size (pooled_optimal)")::DOUBLE AS width,
    SUM(total_reads)::DOUBLE AS reads,
    AVG("Pearson correlation")::DOUBLE AS concordance,
    COUNT(*)::DOUBLE AS replicates
  FROM chip_seq_qc
  WHERE histone_mark IS NOT NULL AND histone_mark != 'Input'
  GROUP BY tissue_code, histone_mark`;

function decodePairs(rows: QueryResult): Pair[] {
  return rows.map((row) => ({
    tissue: asString(row.tissue_code),
    mark: asString(row.histone_mark),
    peaks: asNumber(row.peaks),
    width: asNumber(row.width),
    reads: asNumber(row.reads),
    concordance: asNumber(row.concordance),
    replicates: asNumber(row.replicates),
  }));
}

/** One sequenced library: the row-level QC behind a pooled pair. */
interface Replicate {
  replicate: string;
  reads: number;
  mapped: number;
  peaks: number;
  width: number;
  nrf: number;
  pbc1: number;
  nsc: number;
  rsc: number;
}

function replicatesSQL(tissue: string, mark: string): string {
  return `
    SELECT
      replicate,
      total_reads::DOUBLE AS reads,
      "nodup_mapped_reads (mapq > 30)"::DOUBLE AS mapped,
      "num_peaks (each)"::DOUBLE AS peaks,
      "mean_size (each)"::DOUBLE AS width,
      NRF::DOUBLE AS nrf, PBC1::DOUBLE AS pbc1, NSC::DOUBLE AS nsc, RSC::DOUBLE AS rsc
    FROM chip_seq_qc
    WHERE tissue_code = '${tissue}' AND histone_mark = '${mark}'
    ORDER BY replicate`;
}

function decodeReplicates(rows: QueryResult): Replicate[] {
  return rows.map((row) => ({
    replicate: asString(row.replicate),
    reads: asNumber(row.reads),
    mapped: asNumber(row.mapped),
    peaks: asNumber(row.peaks),
    width: asNumber(row.width),
    nrf: asNumber(row.nrf),
    pbc1: asNumber(row.pbc1),
    nsc: asNumber(row.nsc),
    rsc: asNumber(row.rsc),
  }));
}

// ── Metrics ─────────────────────────────────────────────────────────

const METRICS = [
  { value: "peaks", label: "Peaks" },
  { value: "width", label: "Peak width" },
  { value: "concordance", label: "Replicate r" },
  { value: "reads", label: "Reads" },
] as const;

type Metric = (typeof METRICS)[number]["value"];

const METRIC_TITLE: Record<Metric, string> = {
  peaks: "Peaks called, by mark and tissue",
  width: "Mean peak width, by mark and tissue",
  concordance: "Agreement between replicates, by mark and tissue",
  reads: "Sequencing depth, by mark and tissue",
};

const METRIC_SUBTITLE: Record<Metric, string> = {
  peaks: "Each bar is the number of peaks called from the pooled replicates. All five panels share one scale.",
  width: "Each bar is the mean width of a pooled peak in base pairs. All five panels share one scale.",
  concordance: "Each bar is the Pearson correlation between the two replicates. All five panels share one scale.",
  reads: "Each bar is the total number of reads across the replicates. All five panels share one scale.",
};

function metricValue(pair: Pair, metric: Metric): number {
  return pair[metric];
}

function formatMetric(value: number, metric: Metric): string {
  if (metric === "concordance") return value.toFixed(2);
  if (metric === "width") return formatCount(value);
  return formatCompact(value);
}

const CATEGORIES = TISSUE_CODES.map((code) => ({ key: code, label: TISSUE_NAMES[code], short: code }));
const GUTTER = 196;

const REPLICATE_COLUMNS: Column<Replicate>[] = [
  { key: "replicate", label: "Replicate", value: (row) => row.replicate },
  { key: "reads", label: "Reads", numeric: true, value: (row) => row.reads, render: (row) => formatCount(row.reads) },
  { key: "mapped", label: "Mapped, deduplicated", numeric: true, value: (row) => row.mapped, render: (row) => formatCount(row.mapped) },
  { key: "peaks", label: "Peaks", numeric: true, value: (row) => row.peaks, render: (row) => formatCount(row.peaks) },
  { key: "width", label: "Peak width", numeric: true, value: (row) => row.width, render: (row) => formatCount(row.width) },
  { key: "nrf", label: "NRF", numeric: true, value: (row) => row.nrf, render: (row) => row.nrf.toFixed(2) },
  { key: "pbc1", label: "PBC1", numeric: true, value: (row) => row.pbc1, render: (row) => row.pbc1.toFixed(2) },
  { key: "nsc", label: "NSC", numeric: true, value: (row) => row.nsc, render: (row) => row.nsc.toFixed(2) },
  { key: "rsc", label: "RSC", numeric: true, value: (row) => row.rsc, render: (row) => row.rsc.toFixed(2) },
];

// ── View ────────────────────────────────────────────────────────────

interface HistoneMarksProps {
  onAsk: (text: string) => void;
}

export function HistoneMarks({ onAsk }: HistoneMarksProps) {
  const [metric, setMetric] = useViewState<Metric>("histones.metric", "peaks");
  // There is always a selection, so the replicate table below never has to
  // appear or disappear. It starts on the mark and tissue most readers know.
  const [selected, setSelected] = useViewState("histones.selected", { panel: 2, category: 4 });

  const { data, loading, error } = useQuery(PAIRS_SQL, decodePairs);
  const pairs = useMemo(() => data ?? [], [data]);

  const byKey = useMemo(() => {
    const map = new Map<string, Pair>();
    for (const pair of pairs) map.set(`${pair.mark}|${pair.tissue}`, pair);
    return map;
  }, [pairs]);

  const pairAt = (panel: number, category: number): Pair | undefined =>
    byKey.get(`${HISTONE_MARKS[panel].key}|${TISSUE_CODES[category]}`);

  const panels = useMemo(
    () =>
      HISTONE_MARKS.map((mark) => ({
        key: mark.key,
        label: mark.id,
        sublabel: mark.role,
        values: TISSUE_CODES.map((tissue) => {
          const pair = byKey.get(`${mark.key}|${tissue}`);
          return pair ? metricValue(pair, metric) : 0;
        }),
      })),
    [byKey, metric],
  );

  const spec = multiplesSpec({
    panels,
    categories: CATEGORIES,
    format: (value) => formatMetric(value, metric),
    gutter: GUTTER,
    selected,
  });

  const selectedMark = HISTONE_MARKS[selected.panel];
  const selectedTissue = TISSUE_CODES[selected.category];
  const selectedPair = pairAt(selected.panel, selected.category);
  const replicates = useQuery(replicatesSQL(selectedTissue, selectedMark.key), decodeReplicates);

  // Pointing at a tissue reads every mark there at once.
  function tooltip(cell: MultiplesCell): TooltipData | null {
    if (pairs.length === 0) return null;
    return {
      title: TISSUE_NAMES[TISSUE_CODES[cell.category]],
      rows: HISTONE_MARKS.map((mark, panel) => {
        const pair = pairAt(panel, cell.category);
        return { label: mark.id, value: pair ? formatMetric(metricValue(pair, metric), metric) : "n/a" };
      }),
      note: METRICS.find((option) => option.value === metric)?.label,
    };
  }

  function select(cell: MultiplesCell): void {
    setSelected({ panel: cell.panel, category: cell.category });
    const pair = pairAt(cell.panel, cell.category);
    if (!pair) return;
    const mark = HISTONE_MARKS[cell.panel];
    const tissue = TISSUE_NAMES[TISSUE_CODES[cell.category]];
    onAsk(
      `Let's examine ${mark.id} (${mark.role}) in ${tissue}.\n` +
        `Peak count: ${formatCount(pair.peaks)}, mean peak size: ${pair.width.toFixed(0)} bp, ` +
        `replicate Pearson r: ${pair.concordance.toFixed(3)}, total reads: ${(pair.reads / 1e6).toFixed(1)}M.\n` +
        `What does this ${mark.id} profile tell us about ${tissue}? ` +
        `How does peak count relate to the tissue's known biology?`,
    );
  }

  const table: TableTwin<Pair> = {
    caption: "ChIP-seq quality metrics for each histone mark in each tissue",
    rowKey: (pair) => `${pair.mark}|${pair.tissue}`,
    rows: pairs,
    columns: [
      { key: "mark", label: "Mark", value: (pair) => HISTONE_MARKS.find((mark) => mark.key === pair.mark)?.id ?? pair.mark },
      { key: "tissue", label: "Tissue", value: (pair) => tissueName(pair.tissue) },
      { key: "peaks", label: "Peaks", numeric: true, value: (pair) => pair.peaks, render: (pair) => formatCount(pair.peaks) },
      { key: "width", label: "Peak width (bp)", numeric: true, value: (pair) => pair.width, render: (pair) => formatCount(pair.width) },
      { key: "r", label: "Replicate r", numeric: true, value: (pair) => pair.concordance, render: (pair) => pair.concordance.toFixed(2) },
      { key: "reads", label: "Reads", numeric: true, value: (pair) => pair.reads, render: (pair) => formatCount(pair.reads) },
    ],
  };

  const facts = selectedPair
    ? [
        `${formatCount(selectedPair.peaks)} peaks`,
        `${formatCount(selectedPair.width)} bp wide`,
        `replicate r ${selectedPair.concordance.toFixed(2)}`,
        `${formatCompact(selectedPair.reads)} reads`,
      ]
    : [];

  const footer = (
    <div className="selection-bar">
      <div className="selection-bar__facts">
        <span className="selection-bar__name">
          {selectedMark.id} in {TISSUE_NAMES[selectedTissue]}
        </span>
        {facts.map((fact) => (
          <span key={fact} className="selection-bar__fact">{fact}</span>
        ))}
      </div>
      <span className="selection-bar__hint">Click a bar to list its replicates and ask the advisor about it.</span>
    </div>
  );

  return (
    <Page>
      <PageHeader
        title="Histone marks"
        lede="This page shows ChIP-seq quality metrics for 5 histone marks in 11 tissues. The Metric switch changes what the bars measure. Clicking a bar lists the replicates behind it in the table below and asks the advisor about that mark in that tissue."
        stats={[
          { label: "Histone marks", value: String(STUDY_STATS.histoneMarks), reserve: "5" },
          { label: "Tissues", value: String(STUDY_STATS.tissues), reserve: "11" },
          { label: "ChIP-seq libraries", value: String(STUDY_STATS.chipSeqSamples), reserve: "131" },
        ]}
      />
      <PlotCard
        title={METRIC_TITLE[metric]}
        subtitle={METRIC_SUBTITLE[metric]}
        actions={<Segmented label="Metric" value={metric} options={METRICS} onChange={setMetric} />}
        table={table}
        footer={footer}
        error={error}
      >
        <Plot
          spec={spec}
          layoutDeps={[panels]}
          paintDeps={[selected]}
          label="Small multiples of ChIP-seq quality by histone mark and tissue. Use the arrow keys to read values."
          tooltip={tooltip}
          onSelect={select}
          pending={loading && data !== null}
        />
      </PlotCard>
      <section className="card stack" aria-label="Replicates for the selected mark and tissue">
        <div className="plot-card__titles">
          <h2 className="plot-card__title">
            Replicates for {selectedMark.id} in {TISSUE_NAMES[selectedTissue]}
          </h2>
          <p className="plot-card__subtitle">
            This table lists the libraries behind the selected bar. NRF and PBC1 measure library complexity, and NSC
            and RSC measure enrichment by strand cross-correlation.
          </p>
        </div>
        <DataTable
          caption="Per-replicate ChIP-seq quality metrics"
          columns={REPLICATE_COLUMNS}
          rows={replicates.data ?? []}
          rowKey={(row) => row.replicate}
        />
      </section>
    </Page>
  );
}
