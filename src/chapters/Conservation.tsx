import { useRef, useEffect, useCallback } from "react";
import { TISSUE_CODES, TISSUE_NAMES } from "../data/study";
import { setupCanvas } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";
import { columnValues } from "../data/profile";

const DONUT_W = 280;
const DONUT_H = 280;
const MAX_CATEGORIES = 8;

const DMR_W = 600;
// Profile: tsdmr_stats tissue_code values that are real tissues (query excludes CRCL)
const DMR_MAX_ROWS = columnValues("tsdmr_stats", "tissue_code")
  .filter(tc => (TISSUE_CODES as readonly string[]).includes(tc)).length || 12;
const DMR_BAR_H = 18;
const DMR_GAP = 4;
const DMR_LABEL_W = 110;
const DMR_H = DMR_MAX_ROWS * (DMR_BAR_H + DMR_GAP) + 20;

interface GeneCategory {
  category: string;
  gene_count: number;
}

interface SpeciesGene {
  k_cluster: string;
  count: number;
}

interface TsDMR {
  tissue_code: string;
  tissue: string;
  hyper_100bp: number;
  hypo_100bp: number;
}

const HUES = [140, 40, 210, 330, 270, 80];

function DonutCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<GeneCategory[]>([]);
  const animatorRef = useRef<SpringAnimator | null>(null);

  const cx = DONUT_W / 2;
  const cy = DONUT_H / 2;
  const outerR = 110;
  const innerR = 70;

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const data = dataRef.current;
    const ctx = setupCanvas(canvas, DONUT_W, DONUT_H);
    ctx.clearRect(0, 0, DONUT_W, DONUT_H);
    if (data.length === 0) return;

    const total = data.reduce((s, d) => s + d.gene_count, 0);

    let angle = -Math.PI / 2;
    for (let i = 0; i < data.length; i++) {
      const sweep = positions[i] * Math.PI * 2;
      if (sweep < 0.001) continue;

      ctx.fillStyle = `hsl(${HUES[i % HUES.length]}, 50%, 55%)`;
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, angle, angle + sweep);
      ctx.arc(cx, cy, innerR, angle + sweep, angle, true);
      ctx.closePath();
      ctx.fill();

      // Label
      if (sweep > 0.25) {
        const midAngle = angle + sweep / 2;
        const labelR = (outerR + innerR) / 2;
        const lx = cx + Math.cos(midAngle) * labelR;
        const ly = cy + Math.sin(midAngle) * labelR;
        ctx.fillStyle = "hsl(40, 15%, 96%)";
        ctx.font = '600 9px "JetBrains Mono", monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(data[i].category.split("-").join("\n"), lx, ly);
      }

      angle += sweep;
    }

    // Center label
    ctx.fillStyle = "hsl(30, 40%, 25%)";
    ctx.font = '700 18px "DM Sans", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(total.toLocaleString(), cx, cy - 8);
    ctx.font = '400 11px "JetBrains Mono", monospace';
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.fillText("genes", cx, cy + 12);
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(MAX_CATEGORIES, paint);
    return () => { animatorRef.current?.dispose(); };
  }, [paint]);

  return {
    canvasRef,
    setData(data: GeneCategory[]) {
      dataRef.current = data;
      if (!animatorRef.current) return;
      const total = data.reduce((s, d) => s + d.gene_count, 0);
      const fracs = data.map((d) => d.gene_count / total);
      while (fracs.length < MAX_CATEGORIES) fracs.push(0);
      animatorRef.current.setNormalized(fracs);
    },
  };
}

function DMRCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<TsDMR[]>([]);
  const animatorRef = useRef<SpringAnimator | null>(null);

  const barMaxW = DMR_W - DMR_LABEL_W - 80;

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const data = dataRef.current;
    const ctx = setupCanvas(canvas, DMR_W, DMR_H);
    ctx.clearRect(0, 0, DMR_W, DMR_H);
    if (data.length === 0) return;

    for (let i = 0; i < data.length; i++) {
      const y = i * (DMR_BAR_H + DMR_GAP) + 4;
      const row = data[i];

      // Label
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillStyle = "hsl(30, 20%, 45%)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      const label = TISSUE_NAMES[row.tissue_code as keyof typeof TISSUE_NAMES] || row.tissue;
      ctx.fillText(label, DMR_LABEL_W - 10, y + DMR_BAR_H / 2);

      // Hypo bar (blue)
      const hypoW = positions[i * 2] * barMaxW;
      ctx.fillStyle = "hsl(210, 55%, 55%)";
      ctx.fillRect(DMR_LABEL_W, y, hypoW, DMR_BAR_H / 2 - 1);

      // Hyper bar (red-orange)
      const hyperW = positions[i * 2 + 1] * barMaxW;
      ctx.fillStyle = "hsl(20, 70%, 55%)";
      ctx.fillRect(DMR_LABEL_W, y + DMR_BAR_H / 2 + 1, hyperW, DMR_BAR_H / 2 - 1);

      // Counts
      ctx.font = '400 8px "JetBrains Mono", monospace';
      ctx.fillStyle = "hsl(30, 20%, 55%)";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(row.hypo_100bp.toLocaleString(), DMR_LABEL_W + hypoW + 4, y + DMR_BAR_H / 4);
      ctx.fillText(row.hyper_100bp.toLocaleString(), DMR_LABEL_W + hyperW + 4, y + DMR_BAR_H * 3 / 4);
    }

    // Legend
    const ly = DMR_H - 14;
    ctx.fillStyle = "hsl(210, 55%, 55%)";
    ctx.fillRect(DMR_LABEL_W, ly, 10, 8);
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.font = '400 9px "JetBrains Mono", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("Hypo-DMR", DMR_LABEL_W + 14, ly + 4);

    ctx.fillStyle = "hsl(20, 70%, 55%)";
    ctx.fillRect(DMR_LABEL_W + 90, ly, 10, 8);
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.fillText("Hyper-DMR", DMR_LABEL_W + 104, ly + 4);
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(DMR_MAX_ROWS * 2, paint);
    return () => { animatorRef.current?.dispose(); };
  }, [paint]);

  return {
    canvasRef,
    setData(data: TsDMR[]) {
      dataRef.current = data;
      if (!animatorRef.current) return;
      const maxDMR = Math.max(...data.map((d) => Math.max(d.hyper_100bp, d.hypo_100bp)));
      if (maxDMR === 0) return;
      const values: number[] = [];
      for (const row of data) {
        values.push(row.hypo_100bp / maxDMR);
        values.push(row.hyper_100bp / maxDMR);
      }
      while (values.length < DMR_MAX_ROWS * 2) values.push(0);
      animatorRef.current.setNormalized(values);
    },
  };
}

export function Conservation() {
  const donut = DonutCanvas();
  const dmrChart = DMRCanvas();

  const { data: geneCategories } = useQuery<GeneCategory[]>(
    "SELECT category, gene_count FROM gene_categories ORDER BY gene_count DESC",
    (rows) => rows as unknown as GeneCategory[],
  );

  const { data: speciesClusters } = useQuery<SpeciesGene[]>(
    `SELECT k_cluster, COUNT(*)::DOUBLE AS count
     FROM species_specific_genes
     GROUP BY k_cluster ORDER BY count DESC`,
    (rows) => rows as unknown as SpeciesGene[],
  );

  const { data: tissueGeneCount } = useQuery<{ count: number }>(
    "SELECT COUNT(*)::DOUBLE AS count FROM tissue_specific_genes",
    (rows) => rows[0] as unknown as { count: number },
  );

  const { data: dmrData } = useQuery<TsDMR[]>(
    `SELECT tissue_code, tissue,
            TRY_CAST(hyper_100bp AS DOUBLE) AS hyper_100bp,
            TRY_CAST(hypo_100bp AS DOUBLE) AS hypo_100bp
     FROM tsdmr_stats
     WHERE tissue_code NOT IN ('CRCL')
       AND TRY_CAST(hyper_100bp AS DOUBLE) IS NOT NULL
     ORDER BY (TRY_CAST(hyper_100bp AS DOUBLE) + TRY_CAST(hypo_100bp AS DOUBLE)) DESC`,
    (rows) => rows as unknown as TsDMR[],
  );

  useEffect(() => {
    if (geneCategories) donut.setData(geneCategories);
  }, [geneCategories]);

  useEffect(() => {
    if (dmrData) dmrChart.setData(dmrData);
  }, [dmrData]);

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Cross-Species Conservation &amp; Methylome</h2>
        <p>
          Gene expression categories, species-specific transcription patterns,
          and tissue-specific differentially methylated regions (TsDMRs) reveal
          the landscape of regulatory conservation and divergence.
        </p>
      </div>

      <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
        <div>
          <div className="stat-value">{tissueGeneCount?.count.toLocaleString() ?? "..."}</div>
          <div className="stat-label">Tissue-Specific Genes</div>
        </div>
        <div>
          <div className="stat-value">{speciesClusters ? speciesClusters.reduce((s, c) => s + c.count, 0).toLocaleString() : "..."}</div>
          <div className="stat-label">Species-Specific Genes</div>
        </div>
        <div>
          <div className="stat-value">
            {dmrData ? dmrData.reduce((s, d) => s + d.hyper_100bp + d.hypo_100bp, 0).toLocaleString() : "..."}
          </div>
          <div className="stat-label">TsDMRs Identified</div>
        </div>
      </div>

      {/* Gene expression categories donut */}
      <div className="cluster" style={{ "--cluster-gap": "2rem" } as React.CSSProperties}>
        <div className="canvas-frame">
          <div style={{ width: DONUT_W, height: DONUT_H }}>
            <canvas
              ref={donut.canvasRef}
              style={{ display: "block", width: DONUT_W, height: DONUT_H }}
            />
          </div>
        </div>
        <div className="stack" style={{ "--stack-gap": "0.5rem" } as React.CSSProperties}>
          <div className="text-caption weight-medium">Expression Categories</div>
          {(geneCategories ?? []).map((cat, i) => (
            <div key={cat.category} className="cluster" style={{ "--cluster-gap": "0.375rem" } as React.CSSProperties}>
              <span
                className="legend-swatch"
                style={{ backgroundColor: `hsl(${HUES[i % HUES.length]}, 50%, 55%)` }}
              />
              <span className="text-caption">
                {cat.category} ({cat.gene_count.toLocaleString()})
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* TsDMR chart */}
      <div className="canvas-frame">
        <div className="text-caption weight-medium" style={{ paddingInline: "0.5rem", paddingBlockEnd: "0.5rem" }}>
          Tissue-Specific Differentially Methylated Regions
        </div>
        <div style={{ width: DMR_W, height: DMR_H }}>
          <canvas
            ref={dmrChart.canvasRef}
            style={{ display: "block", width: DMR_W, height: DMR_H }}
          />
        </div>
      </div>

      <p className="text-caption color-muted">
        Of {geneCategories ? geneCategories.reduce((s, c) => s + c.gene_count, 0).toLocaleString() : "~24K"} profiled
        genes, the majority are either expressed in all tissues or not expressed.
        Tissue-enriched genes drive functional specialization. The methylome shows
        cerebellum has dramatically more hypo-DMRs than other tissues, consistent
        with its unique regulatory landscape.
      </p>
    </div>
  );
}
