import { useEffect, useMemo, useState } from "react";
import { Page, PageHeader } from "../components/Page";
import { Legend, type LegendEntry } from "../components/plot/Legend";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { Segmented } from "../components/ui/controls";
import { STUDY_STATS, TISSUE_CODES, TISSUE_NAMES, tissueName } from "../data/study";
import type { QueryResult } from "../lib/db";
import { formatCount, formatShare, formatSpan } from "../lib/plot/scale";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";
import { stackedSpec, type StackSegment } from "../plots/stacked";

// ── Data ────────────────────────────────────────────────────────────

/** How much of one tissue's genome one chromatin state covers. */
interface Coverage {
  tissue: string;
  state: number;
  /** The ChromHMM mnemonic: "TssA". */
  label: string;
  /** The readable name: "Active TSS". */
  name: string;
  category: string;
  segments: number;
  basePairs: number;
}

const COVERAGE_SQL = `
  SELECT tissue_code, state_name, state_label, state_full_name, state_category,
         segment_count::DOUBLE AS segments, total_bp::DOUBLE AS base_pairs
  FROM chromatin_states_labeled`;

function decodeCoverage(rows: QueryResult): Coverage[] {
  return rows.map((row) => ({
    tissue: asString(row.tissue_code),
    state: asNumber(row.state_name),
    label: asString(row.state_label),
    name: asString(row.state_full_name),
    category: asString(row.state_category),
    segments: asNumber(row.segments),
    basePairs: asNumber(row.base_pairs),
  }));
}

/** The state that means "no mark here". It covers most of every genome. */
const QUIESCENT = 13;
const GUTTER = 124;

const QUIESCENT_OPTIONS = [
  { value: "hidden", label: "Marked genome" },
  { value: "shown", label: "Whole genome" },
] as const;

type QuiescentMode = (typeof QUIESCENT_OPTIONS)[number]["value"];

// ── View ────────────────────────────────────────────────────────────

interface ChromatinStatesProps {
  onAsk: (text: string) => void;
}

export function ChromatinStates({ onAsk }: ChromatinStatesProps) {
  const [mode, setMode] = useViewState<QuiescentMode>("chromatin.mode", "hidden");
  const [isolated, setIsolated] = useViewState<string | null>("chromatin.isolated", null);
  const [selected, setSelected] = useState<{ row: number; series: number } | null>(null);

  const { data, loading, error } = useQuery(COVERAGE_SQL, decodeCoverage);
  const coverage = useMemo(() => data ?? [], [data]);

  // The states, in the paper's order, read off the data: the server owns
  // their names.
  const states = useMemo(() => {
    const seen = new Map<number, Coverage>();
    for (const entry of coverage) if (!seen.has(entry.state)) seen.set(entry.state, entry);
    return [...seen.values()].sort((a, b) => a.state - b.state);
  }, [coverage]);

  const byCell = useMemo(() => {
    const map = new Map<string, Coverage>();
    for (const entry of coverage) map.set(`${entry.tissue}|${entry.state}`, entry);
    return map;
  }, [coverage]);

  const genome = useMemo(() => {
    const totals = new Map<string, number>();
    for (const entry of coverage) totals.set(entry.tissue, (totals.get(entry.tissue) ?? 0) + entry.basePairs);
    return totals;
  }, [coverage]);

  const hideQuiescent = mode === "hidden";
  const series = useMemo(
    () => states.filter((state) => !hideQuiescent || state.state !== QUIESCENT).map((state) => ({ key: String(state.state), state: state.state })),
    [states, hideQuiescent],
  );

  const rows = useMemo(
    () =>
      TISSUE_CODES.map((tissue) => {
        const total = genome.get(tissue) ?? 0;
        const quiescent = byCell.get(`${tissue}|${QUIESCENT}`)?.basePairs ?? 0;
        return {
          key: tissue,
          label: TISSUE_NAMES[tissue],
          values: series.map((entry) => byCell.get(`${tissue}|${entry.state}`)?.basePairs ?? 0),
          // What the bar leaves out, so hiding the quiescent state never
          // hides how much of the genome it is.
          endNote: total === 0 ? "" : hideQuiescent ? `${formatShare(quiescent / total)} quiescent` : formatSpan(total),
        };
      }),
    [series, byCell, genome, hideQuiescent],
  );

  // A selection names a row and a series index, and the series list changes
  // with the mode.
  useEffect(() => setSelected(null), [mode]);

  // An isolated state that the current mode hides is no longer isolated.
  const isolatedKey = isolated !== null && series.some((entry) => entry.key === isolated) ? isolated : null;
  const isolatedState = states.find((state) => String(state.state) === isolatedKey);

  const spec = stackedSpec({ series, rows, gutter: GUTTER, isolated: isolatedKey, selected });

  function coverageAt(segment: StackSegment): Coverage | undefined {
    return byCell.get(`${TISSUE_CODES[segment.row]}|${series[segment.series].state}`);
  }

  function tooltip(segment: StackSegment): TooltipData | null {
    const entry = coverageAt(segment);
    if (!entry) return null;
    const total = genome.get(entry.tissue) ?? 0;
    return {
      title: `${entry.name} in ${tissueName(entry.tissue)}`,
      rows: [
        { label: "Of the whole genome", value: formatShare(total > 0 ? entry.basePairs / total : 0), state: entry.state },
        { label: "Covered", value: formatSpan(entry.basePairs) },
        { label: "Segments", value: formatCount(entry.segments) },
        { label: "ChromHMM label", value: entry.label },
        { label: "Category", value: entry.category },
      ],
    };
  }

  function select(segment: StackSegment): void {
    const entry = coverageAt(segment);
    if (!entry) return;
    setSelected({ row: segment.row, series: segment.series });
    const total = genome.get(entry.tissue) ?? 0;
    onAsk(
      `In ${tissueName(entry.tissue)}, the chromatin state ${entry.name} (${entry.label}, ${entry.category}) covers ` +
        `${formatShare(total > 0 ? entry.basePairs / total : 0)} of the genome: ${formatSpan(entry.basePairs)} in ${formatCount(entry.segments)} segments.\n` +
        `How does that compare with the other tissues, and what does it say about this tissue's regulatory landscape?`,
    );
  }

  const legend: LegendEntry[] = states
    .filter((state) => !hideQuiescent || state.state !== QUIESCENT)
    .map((state) => ({ key: String(state.state), label: state.name, state: state.state, group: state.category }));

  const table: TableTwin<Coverage> = {
    caption: "Genome coverage of each chromatin state in each tissue",
    rowKey: (entry) => `${entry.tissue}|${entry.state}`,
    rows: coverage,
    columns: [
      { key: "tissue", label: "Tissue", value: (entry) => tissueName(entry.tissue) },
      { key: "state", label: "State", numeric: true, value: (entry) => entry.state },
      { key: "name", label: "Name", value: (entry) => entry.name },
      { key: "category", label: "Category", value: (entry) => entry.category },
      {
        key: "share",
        label: "Of genome",
        numeric: true,
        value: (entry) => entry.basePairs / (genome.get(entry.tissue) || 1),
        render: (entry) => formatShare(entry.basePairs / (genome.get(entry.tissue) || 1)),
      },
      { key: "bp", label: "Covered", numeric: true, value: (entry) => entry.basePairs, render: (entry) => formatSpan(entry.basePairs) },
      { key: "segments", label: "Segments", numeric: true, value: (entry) => entry.segments, render: (entry) => formatCount(entry.segments) },
    ],
  };

  const title = isolatedState ? `${isolatedState.name} coverage by tissue` : "Chromatin state coverage by tissue";
  const basis = hideQuiescent ? "the marked genome, which excludes the quiescent state" : "the whole genome";
  const subtitle = isolatedState
    ? `Each bar is this state's share of ${basis}. Click the state in the legend again to show every state.`
    : `Each bar divides ${basis} among the chromatin states. Click a state in the legend to plot it alone.`;

  return (
    <Page>
      <PageHeader
        title="Chromatin states"
        lede="This page shows how much of each tissue's genome each ChromHMM chromatin state covers. The quiescent state covers most of every genome, so the plot leaves it out unless Share of is set to Whole genome. Clicking a segment of a bar asks the advisor about that state in that tissue."
        stats={[
          { label: "Chromatin states", value: String(STUDY_STATS.chromatinStates), reserve: "13" },
          { label: "Tissues", value: String(STUDY_STATS.tissues), reserve: "11" },
          { label: "Resolution", value: "200 bp", reserve: "200 bp" },
        ]}
      />
      <PlotCard
        title={title}
        subtitle={subtitle}
        actions={<Segmented label="Share of" value={mode} options={QUIESCENT_OPTIONS} onChange={setMode} />}
        table={table}
        error={error}
        footer={<Legend label="Chromatin states" entries={legend} isolated={isolatedKey} onIsolate={setIsolated} />}
      >
        <Plot
          spec={spec}
          layoutDeps={[rows, isolatedKey]}
          paintDeps={[selected]}
          label="Stacked bars of chromatin state coverage by tissue. Use the arrow keys to read values."
          tooltip={tooltip}
          onSelect={select}
          pending={loading && data !== null}
        />
      </PlotCard>
    </Page>
  );
}
