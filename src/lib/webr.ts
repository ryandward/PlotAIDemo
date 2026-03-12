/**
 * Server-side R rendering — sends SQL + R code to /api/render,
 * which runs DuckDB → parquet → Rscript → PNG.
 */

/** Status callback for loading UI */
export type WebRStatus = (msg: string) => void;

/**
 * Render R code server-side and return a blob URL for the PNG.
 *
 * @param sql - SQL query (server runs it via DuckDB, writes parquet, R reads as `df`)
 * @param code - R code that uses `df` and produces a ggplot
 * @param onStatus - Optional status callback
 * @param width - PNG width in pixels (default 600)
 * @param height - PNG height in pixels (default 450)
 * @returns blob URL of the rendered PNG image
 */
export async function renderGgplot(
  sql: string,
  code: string,
  onStatus?: WebRStatus,
  width = 600,
  height = 450,
): Promise<string> {
  onStatus?.("Rendering plot...");

  const res = await fetch("/api/render", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sql, code, width, height }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Render failed" }));
    throw new Error(err.error || `Render failed (${res.status})`);
  }

  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
