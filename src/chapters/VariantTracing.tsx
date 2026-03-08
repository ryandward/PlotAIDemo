import { useRef, useEffect, useCallback, useState } from "react";
import { setupCanvas } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { rowCount } from "../data/profile";

interface HumanGWAS {
  Domain: string;
  Traits: string;
  PMID: string;
  Year: number;
  Types: string;
  significant: string;
}

interface DogGWAS {
  id: number;
  survey_name: string;
  abbr_text: string;
}

// Canvas table dimensions — derived from profile
const TABLE_W = 820;
const ROW_H = 26;
const HEADER_H = 32;
const MAX_ROWS = rowCount("human_gwas") || 50;
const TABLE_H = HEADER_H + MAX_ROWS * ROW_H + 4;

const DOG_W = 700;
const DOG_ROW_H = 16;
const DOG_ROWS = rowCount("dog_gwas") || 130;
const DOG_H = Math.max(200, DOG_ROWS * DOG_ROW_H + 40);

const DOMAIN_W = 600;
const DOMAIN_H = 120;

const COL_X = [0, 100, 280, 380, 440, 530, 640]; // Domain, Trait, Type, Year, PMID, Enriched, Domain bars
const COL_LABELS = ["Domain", "Trait", "Type", "Year", "PMID", "Enriched"];

type SortKey = "Domain" | "Traits" | "Year";

function GWASTable() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<HumanGWAS[]>([]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const data = dataRef.current;
    const ctx = setupCanvas(canvas, TABLE_W, TABLE_H);
    ctx.clearRect(0, 0, TABLE_W, TABLE_H);
    if (data.length === 0) return;

    const pad = 8;

    // Header
    ctx.fillStyle = "hsl(30, 20%, 40%)";
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let c = 0; c < COL_LABELS.length; c++) {
      ctx.fillText(COL_LABELS[c], COL_X[c] + pad, HEADER_H / 2);
    }

    // Header line
    ctx.strokeStyle = "hsl(30, 15%, 80%)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, HEADER_H);
    ctx.lineTo(TABLE_W, HEADER_H);
    ctx.stroke();

    // Rows
    ctx.font = '400 10px "JetBrains Mono", monospace';
    for (let i = 0; i < Math.min(data.length, MAX_ROWS); i++) {
      const row = data[i];
      const y = HEADER_H + i * ROW_H + ROW_H / 2;

      // Alternating row bg
      if (i % 2 === 0) {
        ctx.fillStyle = "hsl(40, 15%, 96%)";
        ctx.fillRect(0, HEADER_H + i * ROW_H, TABLE_W, ROW_H);
      }

      // Domain (bold)
      ctx.fillStyle = "hsl(30, 40%, 25%)";
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(row.Domain, COL_X[0] + pad, y);

      // Trait
      ctx.font = '400 10px "JetBrains Mono", monospace';
      ctx.fillStyle = "hsl(30, 20%, 35%)";
      const traitText = row.Traits.length > 22 ? row.Traits.slice(0, 22) + "\u2026" : row.Traits;
      ctx.fillText(traitText, COL_X[1] + pad, y);

      // Type
      ctx.fillStyle = "hsl(30, 15%, 55%)";
      ctx.fillText(row.Types, COL_X[2] + pad, y);

      // Year
      ctx.fillText(String(row.Year), COL_X[3] + pad, y);

      // PMID
      ctx.fillText(String(row.PMID), COL_X[4] + pad, y);

      // Enriched badge
      const sig = row.significant === "Yes";
      const bx = COL_X[5] + pad;
      const bw = 38;
      const bh = 16;
      ctx.fillStyle = sig ? "hsl(140, 45%, 45%)" : "hsl(30, 10%, 85%)";
      ctx.beginPath();
      ctx.roundRect(bx, y - bh / 2, bw, bh, 4);
      ctx.fill();
      ctx.fillStyle = sig ? "hsl(140, 20%, 96%)" : "hsl(30, 15%, 55%)";
      ctx.font = '500 8px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.fillText(sig ? "Yes" : "No", bx + bw / 2, y);

      // Row divider
      ctx.strokeStyle = "hsl(30, 10%, 90%)";
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(0, HEADER_H + (i + 1) * ROW_H);
      ctx.lineTo(TABLE_W, HEADER_H + (i + 1) * ROW_H);
      ctx.stroke();
    }
  }, []);

  useEffect(() => {
    paint(); // Initial blank paint
  }, [paint]);

  return {
    canvasRef,
    setData(data: HumanGWAS[]) {
      dataRef.current = data;
      paint();
    },
  };
}

function DogGWASCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<DogGWAS[]>([]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const data = dataRef.current;
    const ctx = setupCanvas(canvas, DOG_W, DOG_H);
    ctx.clearRect(0, 0, DOG_W, DOG_H);
    if (data.length === 0) return;

    // Group by survey
    const groups: Record<string, DogGWAS[]> = {};
    for (const row of data) {
      const key = row.survey_name || "Unknown";
      if (!groups[key]) groups[key] = [];
      groups[key].push(row);
    }

    let yOff = 8;
    const colW = 340;
    let col = 0;

    for (const [survey, items] of Object.entries(groups)) {
      const baseX = col * colW + 8;
      // Survey header
      ctx.fillStyle = "hsl(30, 40%, 30%)";
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(survey, baseX, yOff);
      yOff += 16;

      for (const item of items) {
        ctx.fillStyle = "hsl(30, 15%, 55%)";
        ctx.font = '400 9px "JetBrains Mono", monospace';
        const text = item.abbr_text.length > 40 ? item.abbr_text.slice(0, 40) + "\u2026" : item.abbr_text;
        ctx.fillText(text, baseX + 8, yOff);
        yOff += DOG_ROW_H;
      }
      yOff += 8;

      if (yOff > DOG_H * 0.85 && col === 0) {
        col = 1;
        yOff = 8;
      }
    }
  }, []);

  useEffect(() => { paint(); }, [paint]);

  return {
    canvasRef,
    setData(data: DogGWAS[]) {
      dataRef.current = data;
      paint();
    },
  };
}

// Domain summary bar chart
function DomainChart() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<HumanGWAS[]>([]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const data = dataRef.current;
    const ctx = setupCanvas(canvas, DOMAIN_W, DOMAIN_H);
    ctx.clearRect(0, 0, DOMAIN_W, DOMAIN_H);
    if (data.length === 0) return;

    const domainCounts: Record<string, { total: number; sig: number }> = {};
    for (const row of data) {
      if (!domainCounts[row.Domain]) domainCounts[row.Domain] = { total: 0, sig: 0 };
      domainCounts[row.Domain].total++;
      if (row.significant === "Yes") domainCounts[row.Domain].sig++;
    }

    const entries = Object.entries(domainCounts);
    const maxTotal = Math.max(...entries.map(([, v]) => v.total));
    const barW = 50;
    const gap = 12;
    const barMaxH = 70;
    const startX = 20;

    for (let i = 0; i < entries.length; i++) {
      const [domain, { total, sig }] = entries[i];
      const x = startX + i * (barW + gap);

      // Total bar (dim)
      const totalH = (total / maxTotal) * barMaxH;
      ctx.fillStyle = "hsl(30, 15%, 82%)";
      ctx.fillRect(x, 85 - totalH, barW, totalH);

      // Significant bar (overlaid)
      const sigH = (sig / maxTotal) * barMaxH;
      ctx.fillStyle = "hsl(140, 45%, 50%)";
      ctx.fillRect(x, 85 - sigH, barW, sigH);

      // Label
      ctx.fillStyle = "hsl(30, 20%, 40%)";
      ctx.font = '500 8px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(domain, x + barW / 2, 90);

      // Count
      ctx.font = '600 9px "JetBrains Mono", monospace';
      ctx.textBaseline = "bottom";
      ctx.fillText(`${sig}/${total}`, x + barW / 2, 83 - totalH);
    }

    // Legend
    ctx.fillStyle = "hsl(140, 45%, 50%)";
    ctx.fillRect(startX, 108, 8, 8);
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.font = '400 9px "JetBrains Mono", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText("Significant", startX + 12, 112);
    ctx.fillStyle = "hsl(30, 15%, 82%)";
    ctx.fillRect(startX + 80, 108, 8, 8);
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.fillText("Total", startX + 92, 112);
  }, []);

  useEffect(() => { paint(); }, [paint]);

  return {
    canvasRef,
    setData(data: HumanGWAS[]) {
      dataRef.current = data;
      paint();
    },
  };
}

export function VariantTracing() {
  const [sortBy, setSortBy] = useState<SortKey>("Domain");

  const gwasTable = GWASTable();
  const dogCanvas = DogGWASCanvas();
  const domainChart = DomainChart();

  const { data: humanData } = useQuery<HumanGWAS[]>(
    `SELECT
      "Domain", "Traits", "PMID"::VARCHAR AS "PMID", "Year"::DOUBLE AS "Year", "Types",
      "Significance in enrichment analysis" AS significant
    FROM human_gwas
    ORDER BY "${sortBy}", "Traits"`,
    (rows) => rows as unknown as HumanGWAS[],
  );

  const { data: dogData } = useQuery<DogGWAS[]>(
    `SELECT id::DOUBLE AS id, "survey.name" AS survey_name, abbr_text
     FROM dog_gwas
     ORDER BY "survey.name", id`,
    (rows) => rows as unknown as DogGWAS[],
  );

  useEffect(() => {
    if (humanData) {
      gwasTable.setData(humanData);
      domainChart.setData(humanData);
    }
  }, [humanData]);

  useEffect(() => {
    if (dogData) dogCanvas.setData(dogData);
  }, [dogData]);

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>GWAS Enrichment Analysis</h2>
        <p>
          Phenotype-associated variants from human and canine GWAS tested for
          enrichment in tissue-specific regulatory elements.
        </p>
      </div>

      <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
        <div>
          <div className="stat-value">{MAX_ROWS}</div>
          <div className="stat-label">Human GWAS Traits</div>
        </div>
        <div>
          <div className="stat-value">{DOG_ROWS}</div>
          <div className="stat-label">Dog Behavioral Traits</div>
        </div>
        <div>
          <div className="stat-value">13</div>
          <div className="stat-label">Tissue Enrichments</div>
        </div>
      </div>

      <div className="cluster">
        {(["Domain", "Traits", "Year"] as SortKey[]).map((key) => (
          <button
            key={key}
            className="badge hover-glass"
            data-state={sortBy === key ? "active" : undefined}
            onClick={() => setSortBy(key)}
          >
            Sort: {key}
          </button>
        ))}
      </div>

      <div className="canvas-frame">
        <div style={{ width: TABLE_W, height: TABLE_H }}>
          <canvas
            ref={gwasTable.canvasRef}
            style={{ display: "block", width: TABLE_W, height: TABLE_H }}
          />
        </div>
      </div>

      <div className="canvas-frame">
        <div className="text-caption weight-medium" style={{ paddingInline: "0.5rem" }}>
          Enrichment by domain
        </div>
        <div style={{ width: DOMAIN_W, height: DOMAIN_H }}>
          <canvas
            ref={domainChart.canvasRef}
            style={{ display: "block", width: DOMAIN_W, height: DOMAIN_H }}
          />
        </div>
      </div>

      <div className="canvas-frame">
        <div className="text-caption weight-medium" style={{ paddingInline: "0.5rem" }}>
          Canine behavioral traits ({DOG_ROWS} C-BARQ survey items)
        </div>
        <div style={{ width: DOG_W, height: DOG_H }}>
          <canvas
            ref={dogCanvas.canvasRef}
            style={{ display: "block", width: DOG_W, height: DOG_H }}
          />
        </div>
      </div>

      <p className="text-caption color-muted">
        Cognitive and neurological trait variants show strongest enrichment in brain-specific
        regulatory elements. Behavioral trait variants from C-BARQ consistently map to cortical
        enhancers.
      </p>
    </div>
  );
}
