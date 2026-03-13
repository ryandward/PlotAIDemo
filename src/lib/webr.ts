/**
 * Server-side R rendering — sends SQL + R code to /api/render.
 *
 * When httpgd is available, the server returns { plotIndex } and the image
 * is fetched from /api/httpgd/plot?index=N&width=W&height=H (SVG).
 * Resize = change URL params, no R re-execution needed.
 *
 * Fallback: server returns a PNG blob when httpgd is not available.
 */

/** Status callback for loading UI */
export type WebRStatus = (msg: string) => void;

/** Construct the httpgd image URL for a given plot index and dimensions. */
export function httpgdUrl(plotIndex: number, width: number, height: number): string {
  return `/api/httpgd/plot?index=${plotIndex}&width=${width}&height=${height}&renderer=svg`;
}

/**
 * Render R code server-side and return an image URL + optional plot index.
 *
 * @param sql - SQL query (server runs it via DuckDB, writes CSV, R reads as `df`)
 * @param code - R code that uses `df` and produces a ggplot
 * @param onStatus - Optional status callback
 * @param width - image width in pixels (default 600)
 * @param height - image height in pixels (default 450)
 * @returns imageUrl (blob URL or httpgd URL) and optional plotIndex for resize
 */
export async function renderGgplot(
  sql: string,
  code: string,
  onStatus?: WebRStatus,
  width = 600,
  height = 450,
): Promise<{ imageUrl: string; plotIndex?: number }> {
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

  const contentType = res.headers.get("content-type") || "";

  // httpgd mode: server returns JSON with plotIndex
  if (contentType.includes("application/json")) {
    const data = await res.json();
    const plotIndex = data.plotIndex as number;
    return { imageUrl: httpgdUrl(plotIndex, width, height), plotIndex };
  }

  // PNG fallback: server returns image blob
  const blob = await res.blob();
  return { imageUrl: URL.createObjectURL(blob) };
}
