import { useState } from "react";

const DEFAULT_SQL = `SELECT gene_id, CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST
FROM expression_wide
LIMIT 50`;

const DEFAULT_CODE = `library(ggplot2)

df_long <- df |>
  tidyr::pivot_longer(-gene_id, names_to = "tissue", values_to = "fpkm")

ggplot(df_long, aes(x = tissue, y = log10(fpkm + 1), fill = tissue)) +
  geom_boxplot() +
  theme_minimal() +
  labs(title = "Expression by Tissue", y = "log10(FPKM + 1)")`;

export function Sandbox() {
  const [sql, setSql] = useState(DEFAULT_SQL);
  const [code, setCode] = useState(DEFAULT_CODE);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(false);
  const [plotUrl, setPlotUrl] = useState<string | null>(null);

  async function handleRender() {
    setRendering(true);
    setError(null);
    setStatus("Running SQL + R...");

    try {
      const res = await fetch("/api/sandbox/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sql, code }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error || "Unknown error");
        setStatus(null);
        return;
      }

      if (data.plotIndex != null) {
        // Fetch SVG through the existing /api/httpgd proxy (port-agnostic)
        setPlotUrl(`/api/httpgd/plot?index=${data.plotIndex}&width=800&height=600&renderer=svg&_t=${Date.now()}`);
        setStatus(data.warnings ? `Plot index ${data.plotIndex} — warnings: ${data.warnings}` : `Plot index ${data.plotIndex}`);
      } else {
        setStatus("Done (no plot produced)");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setStatus(null);
    } finally {
      setRendering(false);
    }
  }

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", height: "100vh", fontFamily: "var(--font-code, monospace)" }}>
      {/* Left: editors */}
      <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 16, overflow: "auto", background: "var(--surface-1, #111)" }}>
        <h2 style={{ margin: 0, fontSize: 16, color: "var(--text-1, #eee)" }}>R Sandbox</h2>

        <label style={{ fontSize: 12, color: "var(--text-2, #999)" }}>SQL</label>
        <textarea
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          spellCheck={false}
          style={{
            flex: "0 0 auto",
            minHeight: 120,
            padding: 8,
            fontFamily: "inherit",
            fontSize: 13,
            background: "var(--surface-2, #1a1a1a)",
            color: "var(--text-1, #eee)",
            border: "1px solid var(--border-1, #333)",
            borderRadius: 4,
            resize: "vertical",
          }}
        />

        <label style={{ fontSize: 12, color: "var(--text-2, #999)" }}>R Code</label>
        <textarea
          value={code}
          onChange={(e) => setCode(e.target.value)}
          spellCheck={false}
          style={{
            flex: 1,
            minHeight: 200,
            padding: 8,
            fontFamily: "inherit",
            fontSize: 13,
            background: "var(--surface-2, #1a1a1a)",
            color: "var(--text-1, #eee)",
            border: "1px solid var(--border-1, #333)",
            borderRadius: 4,
            resize: "vertical",
          }}
        />

        <button
          onClick={handleRender}
          disabled={rendering || !sql.trim() || !code.trim()}
          style={{
            padding: "8px 16px",
            fontFamily: "inherit",
            fontSize: 13,
            fontWeight: 600,
            cursor: rendering ? "wait" : "pointer",
            background: rendering ? "#444" : "var(--accent, #4a9)",
            color: "#fff",
            border: "none",
            borderRadius: 4,
          }}
        >
          {rendering ? "Rendering..." : "Render"}
        </button>

        {error && (
          <pre style={{ margin: 0, padding: 8, fontSize: 12, color: "#f66", background: "#1a0000", borderRadius: 4, whiteSpace: "pre-wrap" }}>
            {error}
          </pre>
        )}
        {status && (
          <div style={{ fontSize: 12, color: "var(--text-2, #999)" }}>{status}</div>
        )}
      </div>

      {/* Right: plot output */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", background: "#fff", overflow: "auto" }}>
        {plotUrl ? (
          <img src={plotUrl} alt="R plot" style={{ maxWidth: "100%", maxHeight: "100%" }} />
        ) : (
          <span style={{ color: "#999", fontSize: 14 }}>Plot will appear here</span>
        )}
      </div>
    </div>
  );
}
