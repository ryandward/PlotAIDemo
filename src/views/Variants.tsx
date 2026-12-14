import { useMemo, useState } from "react";
import { Page, PageHeader } from "../components/Page";
import { StaticLegend } from "../components/plot/Legend";
import { Plot, type TooltipData } from "../components/plot/Plot";
import { PlotCard, type TableTwin } from "../components/plot/PlotCard";
import { DataTable, type Column } from "../components/ui/DataTable";
import { Sigil } from "../components/ui/controls";
import type { QueryResult } from "../lib/db";
import { formatCount } from "../lib/plot/scale";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";
import { barsSpec, type BarMark } from "../plots/bars";

// ── Data ────────────────────────────────────────────────────────────

/** A human GWAS trait the study tested for enrichment in dog regulatory elements. */
interface Trait {
  key: string;
  domain: string;
  name: string;
  kind: string;
  year: number;
  /** A PubMed id, or a note such as "This-study" when there is none. */
  source: string;
  enriched: boolean;
}

const TRAIT_SQL = `
  SELECT "Domain" AS domain, "Traits" AS trait, "Types" AS kind, "Year"::DOUBLE AS year,
         "PMID"::VARCHAR AS source, "Significance in enrichment analysis" AS significant
  FROM human_gwas
  ORDER BY "Domain", "Traits"`;

function decodeTraits(rows: QueryResult): Trait[] {
  return rows.map((row, index) => ({
    key: String(index),
    domain: asString(row.domain),
    name: asString(row.trait),
    kind: asString(row.kind),
    year: asNumber(row.year),
    // The column is JSON, so a text value arrives wrapped in quotes.
    source: asString(row.source).replace(/^"|"$/g, ""),
    enriched: asString(row.significant) === "Yes",
  }));
}

/** One item of the dog behaviour survey the canine trait analysis draws on. */
interface SurveyItem {
  /** The row's position in the table. The source's own id column is blank for some rows. */
  key: string;
  section: string;
  text: string;
}

const SURVEY_SQL = `SELECT "survey.name" AS section, abbr_text AS text FROM dog_gwas ORDER BY "survey.name", id`;

function decodeSurvey(rows: QueryResult): SurveyItem[] {
  return rows.map((row, index) => ({ key: String(index), section: asString(row.section), text: asString(row.text) }));
}

// ── Filters ─────────────────────────────────────────────────────────

const OUTCOMES = [
  { value: "all", label: "All traits" },
  { value: "enriched", label: "Enriched" },
  { value: "not", label: "Not enriched" },
] as const;

type OutcomeFilter = (typeof OUTCOMES)[number]["value"];

const GUTTER = 132;

/** The source hyphenates compound domains: "Connective-tissue". */
function readable(domain: string): string {
  return domain.replace(/-/g, " ");
}

function PubMedLink({ source }: { source: string }) {
  if (!/^\d+$/.test(source)) return <span className="color-text-muted">{source}</span>;
  return (
    <a
      className="text-link"
      href={`https://pubmed.ncbi.nlm.nih.gov/${source}/`}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => event.stopPropagation()}
    >
      {source}
    </a>
  );
}

/** The result as a word, with a dot that repeats it: never colour alone. */
function OutcomeCell({ enriched }: { enriched: boolean }) {
  const label = enriched ? "Enriched" : "Not enriched";
  return (
    <span className="inline-pair">
      <span className="status-dot" data-status={enriched ? "ready" : undefined} />
      {label}
    </span>
  );
}

// The result leads, after the trait it belongs to: it is the column the
// table exists for, so it must not be the one a narrow pane scrolls away.
const TRAIT_COLUMNS: Column<Trait>[] = [
  { key: "name", label: "Trait", value: (trait) => trait.name },
  {
    key: "enriched",
    label: "Result",
    collapse: true,
    value: (trait) => (trait.enriched ? 1 : 0),
    render: (trait) => <OutcomeCell enriched={trait.enriched} />,
  },
  { key: "domain", label: "Domain", value: (trait) => readable(trait.domain) },
  { key: "kind", label: "Type", collapse: true, value: (trait) => trait.kind },
  { key: "year", label: "Year", numeric: true, collapse: true, value: (trait) => trait.year },
  { key: "source", label: "PubMed", collapse: true, value: (trait) => trait.source, render: (trait) => <PubMedLink source={trait.source} /> },
];

// ── View ────────────────────────────────────────────────────────────

interface VariantsProps {
  onAsk: (text: string) => void;
}

export function Variants({ onAsk }: VariantsProps) {
  const [domain, setDomain] = useViewState<string | null>("variants.domain", null);
  const [outcome, setOutcome] = useViewState<OutcomeFilter>("variants.outcome", "all");
  const [search, setSearch] = useViewState("variants.search", "");
  const [section, setSection] = useViewState<string | null>("variants.section", null);
  const [selectedTrait, setSelectedTrait] = useState<string | null>(null);

  const traitsQuery = useQuery(TRAIT_SQL, decodeTraits);
  const surveyQuery = useQuery(SURVEY_SQL, decodeSurvey);
  const traits = useMemo(() => traitsQuery.data ?? [], [traitsQuery.data]);
  const survey = useMemo(() => surveyQuery.data ?? [], [surveyQuery.data]);

  // ── Domains ──

  const domains = useMemo(() => {
    const tally = new Map<string, { total: number; enriched: number }>();
    for (const trait of traits) {
      const entry = tally.get(trait.domain) ?? { total: 0, enriched: 0 };
      entry.total += 1;
      if (trait.enriched) entry.enriched += 1;
      tally.set(trait.domain, entry);
    }
    return [...tally.entries()]
      .map(([name, counts]) => ({ name, ...counts }))
      .sort((a, b) => b.total - a.total || b.enriched - a.enriched || a.name.localeCompare(b.name));
  }, [traits]);

  const domainRows = useMemo(
    () =>
      domains.map((entry) => ({
        key: entry.name,
        label: readable(entry.name),
        value: entry.enriched,
        total: entry.total,
        endLabel: `${entry.enriched} of ${entry.total}`,
      })),
    [domains],
  );

  const domainSpec = barsSpec({ rows: domainRows, gutter: GUTTER, selectedKey: domain });

  function domainTooltip(mark: BarMark): TooltipData {
    return {
      title: mark.row.label,
      rows: [
        { label: "Enriched", value: String(mark.row.value), series: "data" },
        { label: "Traits tested", value: String(mark.row.total ?? 0), series: "ghost" },
      ],
      note: "Click to filter the table to this domain.",
    };
  }

  // ── Traits ──

  const needle = search.trim().toLowerCase();
  const shown = useMemo(
    () =>
      traits.filter(
        (trait) =>
          (domain === null || trait.domain === domain) &&
          (outcome === "all" || (outcome === "enriched") === trait.enriched) &&
          (needle === "" || trait.name.toLowerCase().includes(needle) || trait.domain.toLowerCase().includes(needle)),
      ),
    [traits, domain, outcome, needle],
  );

  function selectTrait(trait: Trait): void {
    setSelectedTrait(trait.key);
    const verdict = trait.enriched ? "were significantly enriched" : "were not significantly enriched";
    onAsk(
      `Human GWAS variants for "${trait.name}" (${trait.domain}, ${trait.kind}, ${trait.year}) ${verdict} ` +
        `in the dog's tissue-specific regulatory elements. Which tissues would you expect to carry that signal, ` +
        `and what does the result say about how well dog regulatory annotation transfers to this human trait?`,
    );
  }

  const domainTable: TableTwin<(typeof domains)[number]> = {
    caption: "Traits tested and traits enriched, by domain",
    rowKey: (entry) => entry.name,
    rows: domains,
    columns: [
      { key: "name", label: "Domain", value: (entry) => readable(entry.name) },
      { key: "enriched", label: "Enriched", numeric: true, value: (entry) => entry.enriched },
      { key: "total", label: "Tested", numeric: true, value: (entry) => entry.total },
    ],
  };

  // ── Survey ──

  const sections = useMemo(() => [...new Set(survey.map((item) => item.section))], [survey]);
  const surveyShown = section === null ? survey : survey.filter((item) => item.section === section);

  const enrichedCount = traits.filter((trait) => trait.enriched).length;
  const loaded = traitsQuery.data !== null;
  const tableTitle = domain === null ? "Human traits tested" : `Human traits tested: ${readable(domain)}`;
  const countLabel = `${shown.length} of ${traits.length} traits`;

  return (
    <Page>
      <PageHeader
        title="Disease variants"
        lede="This page lists the human GWAS traits whose variants were tested for enrichment in the dog's tissue-specific regulatory elements, and shows which traits were enriched. Click a bar in the chart to filter the table to one domain. Clicking a row asks the advisor about that trait."
        stats={[
          { label: "Human traits tested", value: loaded ? String(traits.length) : "…", reserve: "49" },
          { label: "Traits enriched", value: loaded ? String(enrichedCount) : "…", reserve: "49" },
          { label: "Dog behaviour survey items", value: surveyQuery.data ? String(survey.length) : "…", reserve: "122" },
        ]}
      />

      <div className="workbench workbench--wide-rail">
        <section className="card stack" aria-label="Human traits tested">
          <div className="plot-card__head">
            <div className="plot-card__titles">
              <h2 className="plot-card__title">{tableTitle}</h2>
              <p className="plot-card__subtitle">Click a row to ask the advisor about that trait.</p>
            </div>
            <span className="field__value">{countLabel}</span>
          </div>
          <div className="cluster">
            {OUTCOMES.map((option) => (
              <Sigil key={option.value} pressed={outcome === option.value} onClick={() => setOutcome(option.value)}>
                {option.label}
              </Sigil>
            ))}
            <input
              className="input control control-sm flex-1"
              data-variant="surface"
              type="search"
              aria-label="Search traits"
              placeholder="Search traits"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <DataTable
            caption="Human GWAS traits tested for enrichment"
            columns={TRAIT_COLUMNS}
            rows={shown}
            rowKey={(trait) => trait.key}
            onRowSelect={selectTrait}
            selectedKey={selectedTrait}
          />
        </section>

        <div className="workbench__rail">
          <PlotCard
            title="Enrichment by domain"
            subtitle="Click a bar to filter the table to that domain, and click it again to clear the filter."
            table={domainTable}
            error={traitsQuery.error}
            footer={
              <StaticLegend
                label="Bars"
                entries={[
                  { key: "enriched", label: "Enriched", series: "data" },
                  { key: "tested", label: "Tested", series: "ghost" },
                ]}
              />
            }
          >
            <Plot
              spec={domainSpec}
              layoutDeps={[domainRows]}
              paintDeps={[domain]}
              label="Bar chart of enriched and tested traits by domain. Use the arrow keys to read values."
              tooltip={domainTooltip}
              onSelect={(mark) => setDomain(domain === mark.key ? null : mark.key)}
            />
          </PlotCard>
        </div>
      </div>

      <section className="card stack" aria-label="Dog behaviour survey">
        <div className="plot-card__titles">
          <h2 className="plot-card__title">Dog behaviour traits</h2>
          <p className="plot-card__subtitle">
            This list shows the {formatCount(survey.length)} items of the dog behaviour survey. Pick a section to show
            only its items.
          </p>
        </div>
        <div className="cluster">
          <Sigil pressed={section === null} onClick={() => setSection(null)}>All sections</Sigil>
          {sections.map((name) => (
            <Sigil key={name} pressed={section === name} onClick={() => setSection(section === name ? null : name)}>
              {name}
            </Sigil>
          ))}
        </div>
        <ul className="chip-list">
          {surveyShown.map((item) => (
            <li key={item.key} className="chip">{item.text}</li>
          ))}
        </ul>
      </section>
    </Page>
  );
}
