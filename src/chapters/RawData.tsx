import { useState, useCallback, useMemo } from "react";
import { useQuery } from "../lib/useQuery";
import type { QueryResult } from "../lib/db";

const TABLES = [
  { id: "expression_wide", label: "Expression Matrix (Wide)", desc: "24,644 genes × 11 tissues, FPKM-UQ" },
  { id: "expression_long", label: "Expression (Long Format)", desc: "Gene × tissue × FPKM, one row per measurement" },
  { id: "chip_seq_qc", label: "ChIP-seq QC", desc: "131 replicates, peak counts, correlation" },
  { id: "rna_seq_qc", label: "RNA-seq QC", desc: "22 libraries, mapping stats, TIN scores" },
  { id: "mbd_seq_qc", label: "MBD-seq QC", desc: "33 methylation capture replicates" },
  { id: "chromatin_states", label: "Chromatin States", desc: "13 states × 11 tissues, segment counts + bp" },
  { id: "chromatin_bed", label: "Chromatin BED", desc: "4.8M segments, genome-wide state annotations" },
  { id: "super_enhancers", label: "Super-Enhancers", desc: "H3K27ac super-enhancer regions per tissue" },
  { id: "methylome", label: "Methylome", desc: "DMR/CMR regions from MBD-seq" },
  { id: "tissue_specific_genes", label: "Tissue-Specific Genes", desc: "2,410 genes with k-cluster assignments" },
  { id: "species_specific_genes", label: "Species-Specific Genes", desc: "3,370 genes with cross-species IDs" },
  { id: "human_gwas", label: "Human GWAS Traits", desc: "49 traits tested for regulatory enrichment" },
  { id: "dog_gwas", label: "Dog Behavioral Traits", desc: "122 C-BARQ behavioral survey items" },
  { id: "tsdmr_stats", label: "TsDMR Statistics", desc: "Tissue-specific DMR counts" },
  { id: "barkbase", label: "BarkBase Samples", desc: "65 public dog RNA-seq samples" },
  { id: "gene_categories", label: "Gene Categories", desc: "Expression category counts" },
];

const PAGE_SIZE = 50;

function formatVal(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "bigint") return Number(v).toLocaleString();
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString() : v.toFixed(4);
  return String(v);
}

function DataTable({ rows, columns }: { rows: QueryResult; columns: string[] }) {
  return (
    <div style={{ overflowX: "auto", maxHeight: "60vh", overflowY: "auto" }}>
      <table className="table">
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((col) => (
                <td key={col} className="text-mono text-caption">
                  {formatVal(row[col])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TableProfile({ tableId }: { tableId: string }) {
  const summarizeTransform = useCallback((r: QueryResult) => r, []);
  const sampleTransform = useCallback((r: QueryResult) => r, []);

  const { data: summary } = useQuery<QueryResult>(
    `SUMMARIZE ${tableId}`,
    summarizeTransform,
  );

  const { data: sample } = useQuery<QueryResult>(
    `SELECT * FROM ${tableId} LIMIT 5`,
    sampleTransform,
  );

  // Build a single UNION ALL query for distinct values of low-cardinality columns
  const distinctSQL = useMemo(() => {
    if (!summary) return null;
    const lowCard = summary.filter(
      (r) => Number(r.approx_unique) <= 30 && Number(r.approx_unique) > 0,
    );
    if (lowCard.length === 0) return null;
    return lowCard
      .map(
        (r) =>
          `SELECT '${r.column_name}' AS _col, "${r.column_name}"::VARCHAR AS _val, COUNT(*)::DOUBLE AS _n FROM ${tableId} GROUP BY "${r.column_name}" ORDER BY _n DESC LIMIT 20`,
      )
      .join(" UNION ALL ");
  }, [summary, tableId]);

  const distinctTransform = useCallback((r: QueryResult) => r, []);
  const { data: distinctData } = useQuery<QueryResult>(
    distinctSQL,
    distinctTransform,
  );

  // Group distinct values by column name
  const distinctByCol = useMemo(() => {
    const map: Record<string, { val: string; n: number }[]> = {};
    if (!distinctData) return map;
    for (const row of distinctData) {
      const col = String(row._col);
      if (!map[col]) map[col] = [];
      map[col].push({ val: String(row._val), n: Number(row._n) });
    }
    return map;
  }, [distinctData]);

  const sampleCols =
    sample && sample.length > 0 ? Object.keys(sample[0]) : [];

  return (
    <div className="stack" style={{ "--stack-gap": "1rem" } as React.CSSProperties}>
      {/* Column profile table */}
      <div className="text-caption weight-medium">Column Profile</div>
      {!summary && (
        <div className="text-caption color-muted">Profiling...</div>
      )}
      {summary && (
        <div style={{ overflowX: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Column</th>
                <th>Type</th>
                <th>Count</th>
                <th>Nulls %</th>
                <th>Unique</th>
                <th>Min</th>
                <th>Max</th>
                <th>Distinct Values</th>
              </tr>
            </thead>
            <tbody>
              {summary.map((row, i) => {
                const colName = String(row.column_name);
                const vals = distinctByCol[colName];
                return (
                  <tr key={i}>
                    <td className="text-mono text-caption weight-medium">
                      {colName}
                    </td>
                    <td className="text-mono text-caption">
                      {String(row.column_type)}
                    </td>
                    <td className="text-mono text-caption">
                      {formatVal(row.count)}
                    </td>
                    <td className="text-mono text-caption">
                      {formatVal(row.null_percentage)}
                    </td>
                    <td className="text-mono text-caption">
                      {formatVal(row.approx_unique)}
                    </td>
                    <td className="text-mono text-caption">
                      {formatVal(row.min)}
                    </td>
                    <td className="text-mono text-caption">
                      {formatVal(row.max)}
                    </td>
                    <td className="text-caption">
                      {vals
                        ? vals.map((v) => (
                            <span
                              key={v.val}
                              className="text-mono"
                              style={{
                                display: "inline-block",
                                padding: "1px 6px",
                                margin: "1px 2px",
                                borderRadius: 3,
                                backgroundColor: "hsl(30, 15%, 93%)",
                                fontSize: "0.75rem",
                              }}
                            >
                              {v.val}{" "}
                              <span style={{ color: "hsl(30, 15%, 60%)" }}>
                                ({v.n})
                              </span>
                            </span>
                          ))
                        : Number(row.approx_unique) > 30
                          ? <span className="color-muted" style={{ fontSize: "0.75rem" }}>
                              {formatVal(row.approx_unique)} values
                            </span>
                          : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Sample rows */}
      {sample && sample.length > 0 && (
        <>
          <div className="text-caption weight-medium">
            Sample Rows (first 5)
          </div>
          <DataTable rows={sample} columns={sampleCols} />
        </>
      )}
    </div>
  );
}

function TableExplorer({ tableId }: { tableId: string }) {
  const [page, setPage] = useState(0);
  const [customSQL, setCustomSQL] = useState("");
  const [activeSQL, setActiveSQL] = useState<string | null>(null);

  const offset = page * PAGE_SIZE;

  const defaultSQL = `SELECT * FROM ${tableId} LIMIT ${PAGE_SIZE} OFFSET ${offset}`;
  const sql = activeSQL || defaultSQL;

  const { data: rows, loading, error } = useQuery<QueryResult>(sql);

  const countTransform = useCallback(
    (r: QueryResult) => r[0] as unknown as { n: number },
    [],
  );
  const { data: countResult } = useQuery<{ n: number }>(
    `SELECT COUNT(*)::DOUBLE AS n FROM ${tableId}`,
    countTransform,
  );

  const totalRows = countResult?.n ?? 0;
  const totalPages = Math.ceil(totalRows / PAGE_SIZE);

  const columns = rows && rows.length > 0 ? Object.keys(rows[0]) : [];

  const runCustom = useCallback(() => {
    if (customSQL.trim()) {
      setActiveSQL(customSQL.trim());
      setPage(0);
    }
  }, [customSQL]);

  const resetQuery = useCallback(() => {
    setActiveSQL(null);
    setCustomSQL("");
    setPage(0);
  }, []);

  return (
    <div className="stack" style={{ "--stack-gap": "0.75rem" } as React.CSSProperties}>
      <div className="cluster" style={{ "--cluster-gap": "0.5rem" } as React.CSSProperties}>
        <span className="text-caption color-muted">
          {totalRows.toLocaleString()} rows
        </span>
        {!activeSQL && totalPages > 1 && (
          <>
            <button
              className="badge hover-glass"
              onClick={() => setPage(Math.max(0, page - 1))}
              disabled={page === 0}
            >
              Prev
            </button>
            <span className="text-caption text-mono">
              {page + 1}/{totalPages}
            </span>
            <button
              className="badge hover-glass"
              onClick={() => setPage(Math.min(totalPages - 1, page + 1))}
              disabled={page >= totalPages - 1}
            >
              Next
            </button>
          </>
        )}
      </div>

      <div className="cluster" style={{ "--cluster-gap": "0.375rem" } as React.CSSProperties}>
        <input
          className="input text-mono"
          value={customSQL}
          onChange={(e) => setCustomSQL(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && runCustom()}
          placeholder={`SELECT * FROM ${tableId} WHERE ...`}
          style={{ flex: 1, minWidth: 0 }}
        />
        <button className="badge hover-glass" data-state="active" onClick={runCustom}>
          Run
        </button>
        {activeSQL && (
          <button className="badge hover-glass" onClick={resetQuery}>
            Reset
          </button>
        )}
      </div>

      {loading && <div className="text-caption color-muted">Querying...</div>}
      {error && <div className="error-text">{error.message}</div>}
      {rows && rows.length > 0 && <DataTable rows={rows} columns={columns} />}
      {rows && rows.length === 0 && (
        <div className="text-caption color-muted">No results</div>
      )}
    </div>
  );
}

export function RawData() {
  const [selectedTable, setSelectedTable] = useState(TABLES[0].id);
  const [mode, setMode] = useState<"profile" | "browse">("profile");

  const table = TABLES.find((t) => t.id === selectedTable)!;

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Data Profiler</h2>
        <p>
          All data from Son et al. 2023 stored as Parquet, queried in-browser
          via DuckDB WASM. Profile columns, inspect values, or write custom SQL.
        </p>
      </div>

      <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
        <div>
          <div className="stat-value">{TABLES.length}</div>
          <div className="stat-label">Tables Available</div>
        </div>
        <div>
          <div className="stat-value">16</div>
          <div className="stat-label">Parquet Files</div>
        </div>
        <div>
          <div className="stat-value">DuckDB</div>
          <div className="stat-label">Query Engine</div>
        </div>
      </div>

      <div className="cluster" style={{ flexWrap: "wrap" } as React.CSSProperties}>
        {TABLES.map((t) => (
          <button
            key={t.id}
            className="badge hover-glass"
            data-state={t.id === selectedTable ? "active" : undefined}
            onClick={() => setSelectedTable(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="cluster" style={{ "--cluster-gap": "0.5rem" } as React.CSSProperties}>
        <span className="text-caption color-muted">{table.desc}</span>
        <span className="text-caption color-muted">|</span>
        <button
          className="badge hover-glass"
          data-state={mode === "profile" ? "active" : undefined}
          onClick={() => setMode("profile")}
        >
          Profile
        </button>
        <button
          className="badge hover-glass"
          data-state={mode === "browse" ? "active" : undefined}
          onClick={() => setMode("browse")}
        >
          Browse
        </button>
      </div>

      <div className="canvas-frame">
        {mode === "profile" ? (
          <TableProfile key={selectedTable} tableId={selectedTable} />
        ) : (
          <TableExplorer key={selectedTable} tableId={selectedTable} />
        )}
      </div>

      <p className="text-caption color-muted">
        Parquet files are loaded via HTTP range requests — no server required.
        DuckDB WASM executes full SQL including JOINs, aggregations, and window functions.
      </p>
    </div>
  );
}
