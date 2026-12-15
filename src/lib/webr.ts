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

/**
 * The size at which the agent is shown a figure. It has the reader's default
 * aspect ratio, so the layout the agent checks is the layout the reader gets,
 * and is large enough for axis labels to be legible in the image.
 */
const AGENT_FIGURE_WIDTH = 720;
const AGENT_FIGURE_HEIGHT = 540;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("The figure could not be read."));
    reader.onload = () => {
      const url = typeof reader.result === "string" ? reader.result : "";
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * A rendered figure as base64 PNG, for sending to the model.
 *
 * The agent that asked for a figure has to see it to say what it shows or to
 * fix it. Returns null when the image cannot be fetched as a PNG, so a figure
 * the reader can see is never reported to the agent as a failure.
 */
export async function figureAsPng(rendered: { imageUrl: string; plotIndex?: number }): Promise<string | null> {
  const url =
    rendered.plotIndex != null
      ? `/api/httpgd/plot?index=${rendered.plotIndex}&width=${AGENT_FIGURE_WIDTH}&height=${AGENT_FIGURE_HEIGHT}&renderer=png`
      : rendered.imageUrl;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (blob.type !== "image/png") return null;
    return await blobToBase64(blob);
  } catch {
    return null;
  }
}
