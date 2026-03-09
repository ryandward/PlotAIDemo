/**
 * DuckDB query client — sends SQL to the server-side DuckDB instance.
 *
 * The server runs a native DuckDB process with all parquet files
 * pre-registered as views. This module is a thin fetch wrapper.
 */

export type QueryResult = Record<string, unknown>[];

export async function query(sql: string): Promise<QueryResult> {
  const res = await fetch("/api/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `Query failed: ${res.status}`);
  }

  return res.json();
}
