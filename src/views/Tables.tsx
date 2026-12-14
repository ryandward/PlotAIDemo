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
  { id: "expression_wide", label: "Expression, wide", description: "24,644 genes by 11 tissues, FPKM-UQ" },
  { id: "expression_long", label: "Expression, long", description: "One row per gene and tissue" },
  { id: "chip_seq_qc", label: "ChIP-seq QC", description: "131 libraries: peak counts, replicate correlation" },
  { id: "rna_seq_qc", label: "RNA-seq QC", description: "22 libraries: mapping statistics, TIN scores" },
  { id: "mbd_seq_qc", label: "MBD-seq QC", description: "33 methylation capture libraries" },
  { id: "chromatin_states", label: "Chromatin states", description: "13 states by 11 tissues: segment counts and base pairs" },
  { id: "chromatin_bed", label: "Chromatin segments", description: "4.8M segments: the genome-wide state annotation" },
  { id: "super_enhancers", label: "Super-enhancers", description: "H3K27ac super-enhancer regions per tissue" },
  { id: "methylome", label: "Methylome", description: "Methylated and differentially methylated regions from MBD-seq" },
  { id: "tissue_specific_genes", label: "Tissue-specific genes", description: "2,410 genes with cluster assignments" },
  { id: "species_specific_genes", label: "Species-specific genes", description: "3,370 genes with cross-species identifiers" },
  { id: "human_gwas", label: "Human GWAS traits", description: "49 traits tested for regulatory enrichment" },
  { id: "dog_gwas", label: "Dog behaviour traits", description: "122 behaviour survey items" },
  { id: "tsdmr_stats", label: "TsDMR counts", description: "Tissue-specific differentially methylated region counts" },
  { id: "barkbase", label: "BarkBase samples", description: "65 public dog RNA-seq samples" },
  { id: "gene_categories", label: "Gene categories", description: "Gene counts by expression category" },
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
  return rows.map((row) => ({
    name: asString(row.column_name),
    type: asString(row.column_type),
    count: asNumber(row.count),
    nullPercent: asNumber(row.null_percentage),
    distinct: asNumber(row.approx_unique),
    min: formatCell(row.min),
    max: formatCell(row.max),
  }));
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
    { key: "distinct", label: "Distinct", numeric: true, value: (column) => column.distinct, render: (column) => formatCount(column.distinct) },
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
  const status = error ? error.message : loading ? "Running the query" : rows.length === 0 ? "No rows" : `${formatCount(rows.length)} rows shown`;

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
        lede="Everything the plots are drawn from: sixteen Parquet tables from Son et al. 2023, queried with DuckDB on the server. Profile a table's columns, page through its rows, or write your own SQL."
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
              <span className="mono">{table.id}</span>: {table.description}
            </p>
          </div>
          <Segmented label="View" value={mode} options={MODES} onChange={setMode} />
        </div>
        {body}
      </section>
    </Page>
  );
}
