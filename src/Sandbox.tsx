import { useState } from "react";
import { StateSwap } from "stablekit.ts";
import { Button } from "./components/ui/controls";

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

  const canRender = !rendering && sql.trim() !== "" && code.trim() !== "";
  const failure = error ? <pre className="note code-block" data-tone="error">{error}</pre> : null;
  const output = plotUrl ? <img src={plotUrl} alt="R plot" /> : <span className="caption">The plot will appear here</span>;

  return (
    <div className="sandbox">
      <section className="sandbox__editors stack" aria-label="Query and code">
        <h1 className="page-title">R sandbox</h1>
        <label className="field">
          <span className="field__label">SQL</span>
          <textarea
            className="input sandbox__sql"
            data-variant="mono"
            value={sql}
            onChange={(e) => setSql(e.target.value)}
            spellCheck={false}
          />
        </label>
        <label className="field flex-1">
          <span className="field__label">R code</span>
          <textarea
            className="input sandbox__code"
            data-variant="mono"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
          />
        </label>
        <Button variant="primary" onClick={handleRender} disabled={!canRender}>
          <StateSwap state={rendering} true="Rendering" false="Render plot" />
        </Button>
        {failure}
        <span className="caption" role="status">{status}</span>
      </section>
      <section className="sandbox__output" aria-label="Plot">
        {output}
      </section>
    </div>
  );
}
