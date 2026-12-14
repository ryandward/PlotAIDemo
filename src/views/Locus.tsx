import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { LuLocateFixed, LuZoomIn, LuZoomOut } from "react-icons/lu";
import { Page, PageHeader } from "../components/Page";
import { Legend, StaticLegend, type LegendEntry } from "../components/plot/Legend";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { Button } from "../components/ui/controls";
import { TISSUE_CODES, TISSUE_NAMES } from "../data/study";
import type { QueryResult } from "../lib/db";
import type { PlotSize } from "../lib/plot/PlotView";
import { clamp, formatCount, formatShare, formatSpan } from "../lib/plot/scale";
import { getPlotTokens } from "../lib/plot/tokens";
import { navigate } from "../lib/router";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";
import { TEXT_TICK, sans, textMeasurer } from "../plots/draw";
import {
  tracksSpec,
  type Enhancer,
  type GeneModel,
  type GenomicWindow,
  type MethylatedRegion,
  type Segment,
  type TrackMark,
} from "../plots/tracks";

// ── Constants ───────────────────────────────────────────────────────

const GUTTER = 124;
/** Flank shown on each side of a gene when the browser opens on it. */
const FLANK = 50_000;
const MIN_SPAN = 2_000;
/** Wider than this and a window holds more segments than is worth sending. */
const MAX_SPAN = 3_000_000;
/** The state that means "no mark here": the background of every tissue row. */
const QUIESCENT = 13;
const DEFAULT_GENE = "GFAP";

const TISSUE_INDEX = new Map<string, number>(TISSUE_CODES.map((code, index) => [code, index]));
const TISSUE_LABELS = TISSUE_CODES.map((code) => TISSUE_NAMES[code]);

/** What may appear in SQL built from something the user typed. */
function sqlSafe(text: string): string {
  return text.replace(/[^A-Za-z0-9_.-]/g, "");
}

// ── Data ────────────────────────────────────────────────────────────

interface Locus extends GeneModel {
  chrom: string;
}

function decodeLoci(rows: QueryResult): Locus[] {
  return rows.map((row) => {
    const id = asString(row.gene_id);
    return {
      id,
      name: asString(row.name) || id,
      chrom: asString(row.chrom),
      start: asNumber(row.gene_start),
      end: asNumber(row.gene_end),
      strand: asString(row.strand),
      biotype: asString(row.biotype),
    };
  });
}

// gene_names can list a gene twice (once per annotation source), so every
// gene query groups by id.
const GENE_COLUMNS = `
  gene_id, ANY_VALUE(COALESCE(NULLIF(gene_name, ''), NULLIF(human_gene_name, ''))) AS name,
  ANY_VALUE(chrom) AS chrom, ANY_VALUE(gene_start)::DOUBLE AS gene_start, ANY_VALUE(gene_end)::DOUBLE AS gene_end,
  ANY_VALUE(strand) AS strand, ANY_VALUE(biotype) AS biotype`;

function geneSQL(term: string): string {
  const safe = sqlSafe(term);
  return `SELECT ${GENE_COLUMNS} FROM gene_names
    WHERE gene_id = '${safe}' OR UPPER(gene_name) = UPPER('${safe}') OR UPPER(human_gene_name) = UPPER('${safe}')
    GROUP BY gene_id LIMIT 1`;
}

function searchSQL(term: string): string {
  const safe = sqlSafe(term);
  return `SELECT ${GENE_COLUMNS} FROM gene_names
    WHERE gene_name ILIKE '${safe}%' OR human_gene_name ILIKE '${safe}%' OR gene_id ILIKE '${safe}%'
    GROUP BY gene_id
    ORDER BY (UPPER(name) = UPPER('${safe}')) DESC, LENGTH(name), name
    LIMIT 8`;
}

interface Region extends GenomicWindow {
  chrom: string;
}

function overlap(region: Region): string {
  return `chrom = '${sqlSafe(region.chrom)}' AND start_bp < ${Math.round(region.end)} AND end_bp > ${Math.round(region.start)}`;
}

function decodeSegments(rows: QueryResult): Segment[] {
  const out: Segment[] = [];
  for (const row of rows) {
    const tissue = TISSUE_INDEX.get(asString(row.tissue_code));
    if (tissue === undefined) continue;
    out.push({ tissue, start: asNumber(row.s), end: asNumber(row.e), state: asNumber(row.state) });
  }
  return out;
}

function decodeEnhancers(rows: QueryResult): Enhancer[] {
  const out: Enhancer[] = [];
  for (const row of rows) {
    const tissue = TISSUE_INDEX.get(asString(row.tissue_code));
    if (tissue === undefined) continue;
    out.push({ tissue, start: asNumber(row.s), end: asNumber(row.e) });
  }
  return out;
}

function decodeMethylation(rows: QueryResult): MethylatedRegion[] {
  return rows.map((row) => {
    const source = asString(row.source);
    const kind = source.includes("tsDMR_hypo") ? "hypo" : source.includes("tsDMR_hyper") ? "hyper" : "common";
    return { kind, start: asNumber(row.s), end: asNumber(row.e) };
  });
}

interface StateLabel {
  state: number;
  label: string;
  name: string;
  category: string;
}

function decodeLabels(rows: QueryResult): StateLabel[] {
  return rows.map((row) => ({
    state: asNumber(row.state_number),
    label: asString(row.state_label),
    name: asString(row.state_full_name),
    category: asString(row.state_category),
  }));
}

const LABEL_SQL = "SELECT state_number, state_label, state_full_name, state_category FROM chromatin_labels ORDER BY state_number";

// The methylome table tags each region with its source file and nothing
// more: a CMR or a tissue-specific DMR, with no tissue attached.
const METHYLATION_NAME: Record<MethylatedRegion["kind"], string> = {
  common: "Methylated region (CMR)",
  hypo: "Tissue-specific hypomethylated region (tsDMR)",
  hyper: "Tissue-specific hypermethylated region (tsDMR)",
};

/** One tissue's coverage by one state, inside the window. A row of the table view. */
interface Coverage {
  key: string;
  tissue: string;
  state: string;
  basePairs: number;
  share: number;
}

// ── Window arithmetic ───────────────────────────────────────────────

function position(value: number): string {
  return formatCount(Math.round(value));
}

function describe(region: Region): string {
  return `${region.chrom}:${position(region.start)}-${position(region.end)}`;
}

/** Keep a window inside its chromosome and inside the zoom limits. */
function constrain(region: Region, chromLength: number): Region {
  const limit = chromLength > 0 ? chromLength : Infinity;
  const span = clamp(region.end - region.start, MIN_SPAN, Math.min(MAX_SPAN, limit));
  const centre = (region.start + region.end) / 2;
  const start = clamp(centre - span / 2, 0, Math.max(0, limit - span));
  return { chrom: region.chrom, start, end: start + span };
}

/**
 * The region to fetch for a view: the view plus one view-width on each side,
 * so a pan of up to a full width is drawn from what is already loaded.
 * Rounded to a kilobase so nearby views share a cache entry.
 */
function fetchRegion(view: Region): Region {
  const span = view.end - view.start;
  return {
    chrom: view.chrom,
    start: Math.max(0, Math.floor((view.start - span) / 1000) * 1000),
    end: Math.ceil((view.end + span) / 1000) * 1000,
  };
}

function covers(outer: Region | null, inner: Region): boolean {
  return outer !== null && outer.chrom === inner.chrom && outer.start <= inner.start && outer.end >= inner.end;
}

const COORDINATES = /^(chr)?([A-Za-z0-9]+)\s*[:\s]\s*([\d,]+)\s*[-–]\s*([\d,]+)$/;

function parseCoordinates(text: string): Region | null {
  const match = COORDINATES.exec(text.trim());
  if (!match) return null;
  const start = Number(match[3].replace(/,/g, ""));
  const end = Number(match[4].replace(/,/g, ""));
  if (!(end > start)) return null;
  return { chrom: `chr${match[2]}`, start, end };
}

// ── View ────────────────────────────────────────────────────────────

interface LocusProps {
  onAsk: (text: string) => void;
  /** A gene id or symbol from the route, or null to open on the default. */
  gene: string | null;
}

export function Locus({ onAsk, gene }: LocusProps) {
  const term = gene ?? DEFAULT_GENE;
  const [view, setView] = useViewState<Region | null>("locus.view", null);
  const [loaded, setLoaded] = useViewState<Region | null>("locus.loaded", null);
  const [openedOn, setOpenedOn] = useViewState<string | null>("locus.gene", null);
  const [isolated, setIsolated] = useViewState<string | null>("locus.isolated", null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeResult, setActiveResult] = useState(0);
  const [message, setMessage] = useState("");

  // ── The gene the browser is opened on ──

  const focusQuery = useQuery(geneSQL(term), decodeLoci);
  const focus = focusQuery.data?.[0] ?? null;
  const notFound = focusQuery.data !== null && focus === null;

  const chromQuery = useQuery(
    view ? `SELECT MAX(end_bp)::DOUBLE AS length FROM chromatin_bed_raw WHERE chrom = '${sqlSafe(view.chrom)}'` : null,
  );
  const chromLength = chromQuery.data?.[0] ? asNumber(chromQuery.data[0].length) : 0;

  // A gesture settles long after the render that created its handler, so
  // the handlers read the current view through a ref.
  const viewRef = useRef(view);
  viewRef.current = view;
  const chromLengthRef = useRef(chromLength);
  chromLengthRef.current = chromLength;

  /** Move to a region and make sure the data behind it is loaded. */
  const goTo = useCallback(
    (region: Region) => {
      const next = constrain(region, region.chrom === viewRef.current?.chrom ? chromLengthRef.current : 0);
      setView(next);
      setLoaded((current) => (covers(current, next) ? current : fetchRegion(next)));
    },
    [setView, setLoaded],
  );

  // Open on the gene the route names, once per gene: coming back to the
  // view later keeps wherever the reader had panned to.
  useEffect(() => {
    if (!focus || openedOn === focus.id) return;
    setOpenedOn(focus.id);
    goTo({ chrom: focus.chrom, start: focus.start - FLANK, end: focus.end + FLANK });
  }, [focus, openedOn, setOpenedOn, goTo]);

  // ── Data for the loaded region ──

  const segmentsQuery = useQuery(
    loaded
      ? `SELECT tissue_code, start_bp::DOUBLE AS s, end_bp::DOUBLE AS e, state_name::DOUBLE AS state
         FROM chromatin_bed_raw WHERE ${overlap(loaded)} AND state_name != ${QUIESCENT}`
      : null,
    decodeSegments,
  );
  const genesQuery = useQuery(
    loaded
      ? `SELECT ${GENE_COLUMNS} FROM gene_names
         WHERE chrom = '${sqlSafe(loaded.chrom)}' AND gene_start < ${Math.round(loaded.end)} AND gene_end > ${Math.round(loaded.start)}
         GROUP BY gene_id`
      : null,
    decodeLoci,
  );
  const enhancersQuery = useQuery(
    loaded ? `SELECT tissue_code, start_bp::DOUBLE AS s, end_bp::DOUBLE AS e FROM super_enhancers WHERE ${overlap(loaded)}` : null,
    decodeEnhancers,
  );
  const methylationQuery = useQuery(
    loaded ? `SELECT source, start_bp::DOUBLE AS s, end_bp::DOUBLE AS e FROM methylome WHERE ${overlap(loaded)}` : null,
    decodeMethylation,
  );
  const labelsQuery = useQuery(LABEL_SQL, decodeLabels);

  const segments = useMemo(() => segmentsQuery.data ?? [], [segmentsQuery.data]);
  const genes = useMemo(() => genesQuery.data ?? [], [genesQuery.data]);
  const enhancers = useMemo(() => enhancersQuery.data ?? [], [enhancersQuery.data]);
  const methylation = useMemo(() => methylationQuery.data ?? [], [methylationQuery.data]);
  const labels = useMemo(() => labelsQuery.data ?? [], [labelsQuery.data]);
  const labelFor = useMemo(() => new Map(labels.map((label) => [label.state, label])), [labels]);

  // ── Gestures ──

  const gestures = useMemo(
    () => ({
      onPan: (dx: number, size: PlotSize) => {
        setView((current) => {
          if (!current) return current;
          const perPixel = (current.end - current.start) / Math.max(1, size.width - GUTTER);
          return constrain({ ...current, start: current.start - dx * perPixel, end: current.end - dx * perPixel }, chromLengthRef.current);
        });
      },
      onZoom: (factor: number, at: number, size: PlotSize) => {
        setView((current) => {
          if (!current) return current;
          // Zoom about the pointer: the base pair under it stays under it.
          const fraction = clamp((at - GUTTER) / Math.max(1, size.width - GUTTER), 0, 1);
          const span = current.end - current.start;
          const anchor = current.start + fraction * span;
          const nextSpan = clamp(span * factor, MIN_SPAN, MAX_SPAN);
          return constrain(
            { ...current, start: anchor - fraction * nextSpan, end: anchor + (1 - fraction) * nextSpan },
            chromLengthRef.current,
          );
        });
      },
      onSettle: () => {
        const settled = viewRef.current;
        if (settled) setLoaded((current) => (covers(current, settled) ? current : fetchRegion(settled)));
      },
    }),
    [setView, setLoaded],
  );

  const zoomBy = (factor: number) => {
    if (!view) return;
    const centre = (view.start + view.end) / 2;
    const half = ((view.end - view.start) * factor) / 2;
    goTo({ chrom: view.chrom, start: centre - half, end: centre + half });
  };

  const recentre = () => {
    if (focus) goTo({ chrom: focus.chrom, start: focus.start - FLANK, end: focus.end + FLANK });
  };

  // ── Search ──

  const [debouncedSearch, setDebouncedSearch] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(search.trim()), 150);
    return () => window.clearTimeout(id);
  }, [search]);
  const searchable = debouncedSearch.length >= 2 && parseCoordinates(debouncedSearch) === null && sqlSafe(debouncedSearch) !== "";
  const resultsQuery = useQuery(searchable ? searchSQL(debouncedSearch) : null, decodeLoci);
  const results = searchable ? resultsQuery.data ?? [] : [];

  function openGene(target: Locus): void {
    setSearch("");
    setSearchOpen(false);
    setMessage("");
    navigate("locus", { gene: target.id });
  }

  function submitSearch(event: FormEvent): void {
    event.preventDefault();
    const region = parseCoordinates(search);
    if (region) {
      setMessage("");
      setSearchOpen(false);
      goTo(region);
      return;
    }
    const pick = results[activeResult] ?? results[0];
    if (pick) openGene(pick);
    else if (search.trim() !== "") setMessage(`No gene matches "${search.trim()}"`);
  }

  function onSearchKey(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSearchOpen(true);
      setActiveResult((index) => Math.min(index + 1, results.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResult((index) => Math.max(index - 1, 0));
    } else if (event.key === "Escape") {
      setSearchOpen(false);
    }
  }

  // ── Plot ──

  const isolatedState = isolated === null ? null : Number(isolated);
  const measure = useMemo(() => textMeasurer(sans(getPlotTokens(), TEXT_TICK)), []);
  const shownWindow = view ?? { start: 0, end: 1 };

  const spec = tracksSpec(
    {
      window: shownWindow,
      tissues: TISSUE_LABELS,
      segments,
      genes,
      enhancers,
      methylation,
      focusGeneId: focus ? focus.id : null,
      isolatedState,
      backgroundState: QUIESCENT,
      gutter: GUTTER,
      gestures,
    },
    measure,
  );

  const chrom = view ? view.chrom : "";
  const place = (start: number, end: number) => `${chrom}:${position(start)}-${position(end)}`;

  function tooltip(mark: TrackMark): TooltipData {
    if (mark.kind === "gene") {
      const { gene: model } = mark;
      return {
        title: model.name,
        rows: [
          { label: "Position", value: place(model.start, model.end) },
          { label: "Length", value: formatSpan(model.end - model.start) },
          { label: "Strand", value: model.strand === "-" ? "reverse" : "forward" },
          { label: "Type", value: model.biotype.replace(/_/g, " ") },
        ],
        note: "Click to centre the window on this gene and ask the advisor about it.",
      };
    }
    if (mark.kind === "segment") {
      const { segment } = mark;
      const label = labelFor.get(segment.state);
      return {
        title: `${label ? label.name : `State ${segment.state}`} in ${TISSUE_LABELS[segment.tissue]}`,
        rows: [
          { label: "Position", value: place(segment.start, segment.end), state: segment.state },
          { label: "Length", value: formatSpan(segment.end - segment.start) },
          ...(label
            ? [
                { label: "ChromHMM label", value: label.label },
                { label: "Category", value: label.category },
              ]
            : []),
        ],
        note: mark.clipped ? "This segment continues past the edge of the window." : "",
      };
    }
    if (mark.kind === "enhancer") {
      const { enhancer } = mark;
      return {
        title: `Super-enhancer in ${TISSUE_LABELS[enhancer.tissue]}`,
        rows: [
          { label: "Position", value: place(enhancer.start, enhancer.end), series: "enhancer" },
          { label: "Length", value: formatSpan(enhancer.end - enhancer.start) },
        ],
      };
    }
    const { region } = mark;
    return {
      title: METHYLATION_NAME[region.kind],
      rows: [
        { label: "Position", value: place(region.start, region.end) },
        { label: "Length", value: formatSpan(region.end - region.start) },
      ],
    };
  }

  function select(mark: TrackMark): void {
    if (mark.kind === "gene") {
      const { gene: model } = mark;
      onAsk(
        `Open the locus of ${model.name} (${model.id}, ${place(model.start, model.end)}, ${model.biotype}). ` +
          `Describe its regulatory landscape across the eleven tissues: which chromatin states cover the gene and its flanks, ` +
          `where super-enhancers sit, and how that lines up with where the gene is expressed.`,
      );
      navigate("locus", { gene: model.id });
      return;
    }
    const nearby = focus ? ` near ${focus.name}` : "";
    if (mark.kind === "segment") {
      const { segment } = mark;
      const label = labelFor.get(segment.state);
      onAsk(
        `At ${place(segment.start, segment.end)}${nearby}, ${TISSUE_LABELS[segment.tissue]} carries the chromatin state ` +
          `${label ? `${label.name} (${label.label})` : segment.state} over ${formatSpan(segment.end - segment.start)}. ` +
          `What state do the other tissues carry at this position, and what does the difference suggest about tissue-specific regulation here?`,
      );
    } else if (mark.kind === "enhancer") {
      const { enhancer } = mark;
      onAsk(
        `${TISSUE_LABELS[enhancer.tissue]} has a super-enhancer at ${place(enhancer.start, enhancer.end)}${nearby}, ` +
          `${formatSpan(enhancer.end - enhancer.start)} long. Which genes does it overlap or sit beside, ` +
          `and are they expressed specifically in this tissue?`,
      );
    } else {
      const { region } = mark;
      onAsk(
        `There is a ${METHYLATION_NAME[region.kind].toLowerCase()} at ${place(region.start, region.end)}${nearby}. ` +
          `Which chromatin states overlap it in each tissue, and is it near a gene whose expression differs between tissues?`,
      );
    }
  }

  // ── What is in view ──

  const inView = useMemo(() => {
    const coverage: Coverage[] = [];
    if (!view) return { genes: 0, enhancers: 0, coverage };
    const visible = (start: number, end: number) => end > view.start && start < view.end;
    const span = view.end - view.start;
    const covered = new Map<string, number>();
    for (const segment of segments) {
      if (!visible(segment.start, segment.end)) continue;
      const key = `${segment.tissue}|${segment.state}`;
      const length = Math.min(segment.end, view.end) - Math.max(segment.start, view.start);
      covered.set(key, (covered.get(key) ?? 0) + length);
    }
    TISSUE_LABELS.forEach((tissue, index) => {
      let marked = 0;
      for (const label of labels) {
        const basePairs = covered.get(`${index}|${label.state}`) ?? 0;
        if (basePairs === 0) continue;
        marked += basePairs;
        coverage.push({ key: `${index}|${label.state}`, tissue, state: label.name, basePairs, share: basePairs / span });
      }
      // What no segment covers is the quiescent state, which is not fetched.
      const rest = Math.max(0, span - marked);
      const quiescent = labelFor.get(QUIESCENT);
      coverage.push({ key: `${index}|rest`, tissue, state: quiescent ? quiescent.name : "Quiescent", basePairs: rest, share: rest / span });
    });
    return {
      genes: genes.filter((model) => visible(model.start, model.end)).length,
      enhancers: enhancers.filter((enhancer) => visible(enhancer.start, enhancer.end)).length,
      coverage,
    };
  }, [view, segments, genes, enhancers, labels, labelFor]);

  const table: TableTwin<Coverage> = {
    caption: "Chromatin state coverage of the window, by tissue",
    rowKey: (row) => row.key,
    rows: inView.coverage,
    columns: [
      { key: "tissue", label: "Tissue", value: (row) => row.tissue },
      { key: "state", label: "State", value: (row) => row.state },
      { key: "bp", label: "Covered", numeric: true, value: (row) => row.basePairs, render: (row) => formatSpan(row.basePairs) },
      { key: "share", label: "Of window", numeric: true, value: (row) => row.share, render: (row) => formatShare(row.share) },
    ],
  };

  const legend: LegendEntry[] = labels
    .filter((label) => label.state !== QUIESCENT)
    .map((label) => ({ key: String(label.state), label: label.name, state: label.state, group: label.category }));

  const pending = segmentsQuery.loading && segmentsQuery.data !== null;
  // The window can be panned or sent anywhere, so the gene only titles the
  // plot while it is still in view.
  const focusInView = focus !== null && view !== null && focus.chrom === view.chrom && focus.end > view.start && focus.start < view.end;
  const title = focusInView ? `Region around ${focus.name}` : view ? `Region on ${view.chrom}` : "Locus";
  const coordinates = view ? describe(view) : "…";
  const spanLabel = view ? formatSpan(view.end - view.start) : "…";
  const status = notFound ? `No gene matches "${term}"` : message;
  const dropdown =
    searchOpen && results.length > 0 ? (
      <ul className="dropdown" role="listbox" id="locus-results">
        {results.map((result, index) => (
          <li key={result.id} role="option" aria-selected={index === activeResult}>
            <button
              type="button"
              className="menu-item"
              data-active={index === activeResult}
              // The input blurs on pointer down, which would close the list
              // before the click lands.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => openGene(result)}
            >
              <span>{result.name}</span>
              <span className="menu-item__meta">
                {result.chrom}:{position(result.start)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    ) : null;

  return (
    <Page>
      <PageHeader
        title="Locus browser"
        lede="This page draws one window of the genome, with a row of chromatin states for each tissue and rows for genes and methylated regions. A black bar over a tissue's row marks a super-enhancer. Search for a gene or coordinates to move the window, and click any mark to ask the advisor about it."
        stats={[
          { label: "Window", value: spanLabel, reserve: "3.00 Mb" },
          { label: "Genes in view", value: view ? String(inView.genes) : "…", reserve: "999" },
          { label: "Super-enhancers in view", value: view ? String(inView.enhancers) : "…", reserve: "999" },
        ]}
      />
      <PlotCard
        title={title}
        subtitle={
          <span className="locus-toolbar">
            <span className="mono">{coordinates}</span>
            <span>Drag the plot to pan. Pinch, or hold Ctrl and scroll, to zoom.</span>
          </span>
        }
        actions={
          <div className="locus-toolbar locus-toolbar--controls">
            <form className="dropdown-anchor locus-toolbar__search" onSubmit={submitSearch} role="search">
              <input
                className="input control control-sm w-full"
                data-variant="surface"
                role="combobox"
                aria-label="Find a gene or enter coordinates"
                aria-expanded={searchOpen && results.length > 0}
                aria-controls="locus-results"
                aria-autocomplete="list"
                placeholder="Gene, or chr9:18,400,000-18,700,000"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setSearchOpen(true);
                  setActiveResult(0);
                }}
                onFocus={() => setSearchOpen(true)}
                onBlur={() => setSearchOpen(false)}
                onKeyDown={onSearchKey}
              />
              {dropdown}
            </form>
            <Button variant="component" size="icon" aria-label="Zoom in" onClick={() => zoomBy(0.5)}>
              <LuZoomIn />
            </Button>
            <Button variant="component" size="icon" aria-label="Zoom out" onClick={() => zoomBy(2)}>
              <LuZoomOut />
            </Button>
            <Button variant="component" size="icon" aria-label="Centre on the gene" onClick={recentre}>
              <LuLocateFixed />
            </Button>
          </div>
        }
        table={table}
        error={focusQuery.error ?? segmentsQuery.error}
        footer={
          <div className="stack">
            <span className="caption status-line" role="status" data-tone={status ? "error" : undefined}>{status}</span>
            <Legend label="Chromatin states" entries={legend} isolated={isolated} onIsolate={setIsolated} />
            <StaticLegend
              label="Other marks"
              entries={[
                { key: "enhancer", label: "Super-enhancer", series: "enhancer" },
                { key: "common", label: "Methylated region (CMR)", series: "ghost" },
                { key: "hypo", label: "tsDMR, hypomethylated", series: "down" },
                { key: "hyper", label: "tsDMR, hypermethylated", series: "up" },
              ]}
            />
          </div>
        }
      >
        <Plot
          spec={spec}
          layoutDeps={[view, segments, genes, enhancers, methylation, focus, isolatedState]}
          label="Chromatin states, genes, super-enhancers and methylation along a genomic window, by tissue. Arrow keys move between marks, plus and minus zoom."
          tooltip={tooltip}
          onSelect={select}
          pending={pending}
        />
      </PlotCard>
    </Page>
  );
}

