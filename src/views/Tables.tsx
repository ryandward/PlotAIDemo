import { useMemo, useState, type FormEvent } from "react";
import { Page, PageHeader } from "../components/Page";
import { DataTable, type Column } from "../components/ui/DataTable";
import { Button, Segmented, Sigil } from "../components/ui/controls";
import type { QueryResult } from "../lib/db";
import { formatCount } from "../lib/plot/scale";
import { asNumber, asString } from "../lib/rows";
import { useQuery } from "../lib/useQuery";
import { useViewState } from "../lib/viewState";

const TABLES = [
  { id: "expression_wide", label: "Expression, wide", description: "This table has one row for each of 24,644 genes and one FPKM-UQ column for each of the 11 tissues." },
  { id: "expression_long", label: "Expression, long", description: "This table holds the same expression values with one row for each gene in each tissue." },
  { id: "chip_seq_qc", label: "ChIP-seq QC", description: "This table has one row for each of the 131 ChIP-seq libraries, with its peak count and replicate correlation." },
  { id: "rna_seq_qc", label: "RNA-seq QC", description: "This table has one row for each of the 22 RNA-seq libraries, with its mapping statistics and TIN score." },
  { id: "mbd_seq_qc", label: "MBD-seq QC", description: "This table has one row for each of the 33 MBD-seq methylation capture libraries." },
  { id: "chromatin_states", label: "Chromatin states", description: "This table gives the number of segments and base pairs that each of the 13 chromatin states covers in each of the 11 tissues." },
  { id: "chromatin_bed", label: "Chromatin segments", description: "This table has one row for each chromatin state segment along the genome, about 4.8 million in all." },
  { id: "super_enhancers", label: "Super-enhancers", description: "This table lists the super-enhancer regions called from H3K27ac in each tissue." },
  { id: "methylome", label: "Methylome", description: "This table lists the methylated regions and the differentially methylated regions called from MBD-seq." },
  { id: "tissue_specific_genes", label: "Tissue-specific genes", description: "This table lists the 2,410 tissue-specific genes and the cluster each one was assigned to." },
  { id: "species_specific_genes", label: "Species-specific genes", description: "This table lists the 3,370 species-specific genes with their identifiers in other species." },
  { id: "human_gwas", label: "Human GWAS traits", description: "This table lists the 49 human GWAS traits that were tested for enrichment in the dog's regulatory elements." },
  { id: "dog_gwas", label: "Dog behaviour traits", description: "This table lists the 122 items of the dog behaviour survey." },
  { id: "tsdmr_stats", label: "TsDMR counts", description: "This table counts the tissue-specific differentially methylated regions in each tissue." },
  { id: "barkbase", label: "BarkBase samples", description: "This table lists 65 public dog RNA-seq samples from BarkBase." },
  { id: "gene_categories", label: "Gene categories", description: "This table counts the genes in each expression category." },
] as const;

type TableId = (typeof TABLES)[number]["id"];

const MODES = [
  { value: "profile", label: "Profile" },
  { value: "browse", label: "Browse" },
] as const;

type Mode = (typeof MODES)[number]["value"];

const PAGE_SIZE = 50;
/** A column with at most this many distinct values has them listed. */
const LISTED_VALUES = 30;

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "bigint") return formatCount(Number(value));
  if (typeof value === "number") return Number.isInteger(value) ? formatCount(value) : value.toFixed(4);
  return String(value);
}

function sortValue(value: unknown): string | number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return formatCell(value);
}

type Row = QueryResult[number];

/** Columns for an arbitrary result: one per key of its first row. */
function columnsFor(rows: QueryResult): Column<Row>[] {
  if (rows.length === 0) return [];
  return Object.keys(rows[0]).map((key) => ({
    key,
    label: key,
    numeric: typeof rows[0][key] === "number" || typeof rows[0][key] === "bigint",
    value: (row: Row) => sortValue(row[key]),
    render: (row: Row) => formatCell(row[key]),
  }));
}

// ── Profile ─────────────────────────────────────────────────────────

interface ColumnProfile {
  name: string;
  type: string;
  count: number;
  nullPercent: number;
  distinct: number;
  min: string;
  max: string;
}

function decodeProfile(rows: QueryResult): ColumnProfile[] {
  return rows.map((row) => {
    const count = asNumber(row.count);
    const nullPercent = asNumber(row.null_percentage);
    return {
      name: asString(row.column_name),
      type: asString(row.column_type),
      count,
      nullPercent,
      // SUMMARIZE estimates this, and the estimate can come out above the
      // number of values the column holds. A column cannot have more distinct
      // values than non-null rows, so that count bounds it.
      distinct: Math.min(asNumber(row.approx_unique), Math.round(count * (1 - nullPercent / 100))),
      min: formatCell(row.min),
      max: formatCell(row.max),
    };
  });
}

interface ValueCount {
  column: string;
  value: string;
  count: number;
}

function decodeValues(rows: QueryResult): ValueCount[] {
  return rows.map((row) => ({ column: asString(row._col), value: asString(row._val), count: asNumber(row._n) }));
}

function ValueChips({ profile, values }: { profile: ColumnProfile; values: ValueCount[] | undefined }) {
  if (values) {
    return (
      <span className="chip-list">
        {values.map((entry) => (
          <span key={entry.value} className="chip">
            {entry.value}
            <span className="chip__count">{formatCount(entry.count)}</span>
          </span>
        ))}
      </span>
    );
  }
  if (profile.distinct > LISTED_VALUES) return <span className="color-text-faint">{formatCount(profile.distinct)} distinct</span>;
  return null;
}

function TableProfile({ tableId }: { tableId: TableId }) {
  const profile = useQuery(`SUMMARIZE ${tableId}`, decodeProfile);
  const sample = useQuery(`SELECT * FROM ${tableId} LIMIT 5`);

  // One UNION ALL over the low-cardinality columns, so listing their values
  // is a single round trip.
  const valuesSQL = useMemo(() => {
    const listed = (profile.data ?? []).filter((column) => column.distinct > 0 && column.distinct <= LISTED_VALUES);
    if (listed.length === 0) return null;
    return listed
      .map(
        (column) =>
          `(SELECT '${column.name}' AS _col, "${column.name}"::VARCHAR AS _val, COUNT(*)::DOUBLE AS _n FROM ${tableId} GROUP BY "${column.name}" ORDER BY _n DESC LIMIT 20)`,
      )
      .join(" UNION ALL ");
  }, [profile.data, tableId]);
  const values = useQuery(valuesSQL, decodeValues);

  const valuesByColumn = useMemo(() => {
    const map = new Map<string, ValueCount[]>();
    for (const entry of values.data ?? []) {
      const list = map.get(entry.column) ?? [];
      list.push(entry);
      map.set(entry.column, list);
    }
    return map;
  }, [values.data]);

  const columns: Column<ColumnProfile>[] = [
    { key: "name", label: "Column", value: (column) => column.name, render: (column) => <span className="mono">{column.name}</span> },
    { key: "type", label: "Type", value: (column) => column.type, render: (column) => <span className="mono color-text-muted">{column.type}</span> },
    { key: "count", label: "Rows", numeric: true, value: (column) => column.count, render: (column) => formatCount(column.count) },
    { key: "nulls", label: "Null %", numeric: true, value: (column) => column.nullPercent, render: (column) => column.nullPercent.toFixed(1) },
    { key: "distinct", label: "Distinct, approx.", numeric: true, value: (column) => column.distinct, render: (column) => formatCount(column.distinct) },
    { key: "min", label: "Min", value: (column) => column.min, render: (column) => <span className="mono wrap-anywhere">{column.min}</span> },
    { key: "max", label: "Max", value: (column) => column.max, render: (column) => <span className="mono wrap-anywhere">{column.max}</span> },
    {
      key: "values",
      label: "Values",
      value: (column) => column.distinct,
      render: (column) => <ValueChips profile={column} values={valuesByColumn.get(column.name)} />,
    },
  ];

  const sampleRows = sample.data ?? [];

  return (
    <div className="stack">
      <DataTable caption="Profile of each column" columns={columns} rows={profile.data ?? []} rowKey={(column) => column.name} />
      <h3 className="section-title">First five rows</h3>
      <DataTable
        caption="The first five rows of the table"
        columns={columnsFor(sampleRows)}
        rows={sampleRows}
        rowKey={(row) => String(sampleRows.indexOf(row))}
      />
    </div>
  );
}

// ── Browse ──────────────────────────────────────────────────────────

function TableBrowser({ tableId, totalRows }: { tableId: TableId; totalRows: number }) {
  const [page, setPage] = useState(0);
  const [draft, setDraft] = useState("");
  const [customSQL, setCustomSQL] = useState<string | null>(null);

  const sql = customSQL ?? `SELECT * FROM ${tableId} LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}`;
  const { data, loading, error } = useQuery(sql);
  const rows = data ?? [];
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));

  function run(event: FormEvent): void {
    event.preventDefault();
    const trimmed = draft.trim();
    if (trimmed) setCustomSQL(trimmed);
  }

  function reset(): void {
    setCustomSQL(null);
    setDraft("");
    setPage(0);
  }

  const paging = customSQL === null;
  const rowCount = `${formatCount(rows.length)} ${rows.length === 1 ? "row" : "rows"}`;
  const status = error
    ? error.message
    : loading
      ? "The query is running."
      : rows.length === 0
        ? "The query returned no rows."
        : paging
          ? `This page shows ${rowCount}.`
          : `The query returned ${rowCount}.`;

  return (
    <div className="stack">
      <form className="cluster" onSubmit={run}>
        <input
          className="input control control-sm flex-1"
          data-variant="mono"
          aria-label="SQL query"
          placeholder={`SELECT * FROM ${tableId} WHERE ...`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
        />
        <Button type="submit" variant="primary" size="sm" disabled={draft.trim() === ""}>Run query</Button>
        <span className="ghost" data-awake={!paging}>
          <Button variant="ghost" size="sm" onClick={reset}>Back to the table</Button>
        </span>
      </form>
      <div className="cluster spread">
        <span className="caption" role="status" data-tone={error ? "error" : undefined}>{status}</span>
        <div className="cluster ghost" data-awake={paging && totalPages > 1}>
          <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="field__value">
            Page {page + 1} of {formatCount(totalPages)}
          </span>
          <Button variant="ghost" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      </div>
      <div className="plot" data-pending={loading && data !== null}>
        <DataTable caption="Query results" columns={columnsFor(rows)} rows={rows} rowKey={(row) => String(rows.indexOf(row))} />
      </div>
    </div>
  );
}

// ── View ────────────────────────────────────────────────────────────

export function Tables() {
  const [tableId, setTableId] = useViewState<TableId>("tables.table", TABLES[0].id);
  const [mode, setMode] = useViewState<Mode>("tables.mode", "profile");

  const table = TABLES.find((candidate) => candidate.id === tableId) ?? TABLES[0];
  const count = useQuery(`SELECT COUNT(*)::DOUBLE AS n FROM ${table.id}`);
  const totalRows = count.data?.[0] ? asNumber(count.data[0].n) : 0;
  const rowsLabel = count.data ? formatCount(totalRows) : "…";

  // Keyed by table, so switching tables starts the browser at page one with
  // an empty query box.
  const body =
    mode === "profile" ? <TableProfile key={table.id} tableId={table.id} /> : <TableBrowser key={table.id} tableId={table.id} totalRows={totalRows} />;

  return (
    <Page>
      <PageHeader
        title="Tables"
        lede="This page shows the 16 tables that the other pages plot. They come from Son et al. 2023 and the server queries them with DuckDB. Pick a table, then use Profile to see a summary of each column, or Browse to page through its rows and run your own SQL."
        stats={[
          { label: "Tables", value: String(TABLES.length), reserve: "16" },
          { label: "Rows in this table", value: rowsLabel, reserve: "24,644,000" },
        ]}
      />
      <div className="cluster" role="group" aria-label="Table">
        {TABLES.map((candidate) => (
          <Sigil key={candidate.id} pressed={candidate.id === table.id} onClick={() => setTableId(candidate.id)}>
            {candidate.label}
          </Sigil>
        ))}
      </div>
      <section className="card stack" aria-label={table.label}>
        <div className="plot-card__head">
          <div className="plot-card__titles">
            <h2 className="plot-card__title">{table.label}</h2>
            <p className="plot-card__subtitle">
              {table.description} Its name in SQL is <span className="mono">{table.id}</span>.
            </p>
          </div>
          <Segmented label="View" value={mode} options={MODES} onChange={setMode} />
        </div>
        {body}
      </section>
    </Page>
  );
}
