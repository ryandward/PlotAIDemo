import { useRef, useEffect, useCallback } from "react";
import { TISSUE_NAMES, CHROMATIN_STATES } from "../data/study";
import { columnValues } from "../data/profile";
import { setupCanvas, STATE_COLORS } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";

// ── Geometry from static profile (module-level, synchronous) ──

const STATE_NAMES = columnValues("chromatin_states", "state_name")
  .sort((a, b) => parseInt(a) - parseInt(b));
const TISSUE_LIST = columnValues("chromatin_states", "tissue_code");

const ROWS = TISSUE_LIST.length;
const COLS = STATE_NAMES.length;
const TOTAL_BINS = ROWS * COLS;

const BAR_H = 22;
const BAR_GAP = 3;
const LABEL_W = 90;
const BAR_W = 700;
const CHART_W = LABEL_W + BAR_W + 12;
const CHART_H = ROWS * (BAR_H + BAR_GAP) + 8;

// ── Display metadata ──

const STATE_LABEL: Record<string, string> = {};
for (const s of CHROMATIN_STATES) {
  STATE_LABEL[s.id.slice(1)] = s.name;
  STATE_LABEL[s.id] = s.name;
}

function stateColor(stateName: string): string {
  const n = parseInt(stateName.replace(/^E/i, ""));
  return STATE_COLORS[n] || `hsl(${(n * 30) % 360}, 40%, 55%)`;
}

// ── Canvas renderer ──

interface ChromRow {
  tissue_code: string;
  state_name: string;
  total_bp: number;
}

function ChromatinCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animatorRef = useRef<SpringAnimator | null>(null);

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = setupCanvas(canvas, CHART_W, CHART_H);
    ctx.clearRect(0, 0, CHART_W, CHART_H);

    for (let r = 0; r < ROWS; r++) {
      const tc = TISSUE_LIST[r] as keyof typeof TISSUE_NAMES;
      const y = r * (BAR_H + BAR_GAP) + 4;

      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.fillStyle = "hsl(30, 20%, 45%)";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(TISSUE_NAMES[tc] || tc, LABEL_W - 10, y + BAR_H / 2);

      let xOff = LABEL_W;
      for (let s = 0; s < COLS; s++) {
        const idx = r * COLS + s;
        const segW = positions[idx] * BAR_W;
        if (segW < 0.5) continue;

        ctx.fillStyle = stateColor(STATE_NAMES[s]);
        ctx.fillRect(xOff, y, segW, BAR_H);
        xOff += segW;
      }
    }
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(TOTAL_BINS, paint);
    return () => { animatorRef.current?.dispose(); };
  }, [paint]);

  return {
    canvasRef,
    setData(data: ChromRow[]) {
      if (!animatorRef.current) return;
      const flat: number[] = [];
      for (const tc of TISSUE_LIST) {
        const tissueData = data.filter((d) => d.tissue_code === tc);
        const totalBp = tissueData.reduce((s, d) => s + d.total_bp, 0);
        for (const sn of STATE_NAMES) {
          const entry = tissueData.find((d) => d.state_name === sn);
          flat.push(entry && totalBp > 0 ? entry.total_bp / totalBp : 0);
        }
      }
      animatorRef.current.setNormalized(flat);
    },
  };
}

// ── Component ──

export function ChromatinStates() {
  const chart = ChromatinCanvas();

  const { data } = useQuery<ChromRow[]>(
    "SELECT tissue_code, state_name, total_bp::DOUBLE AS total_bp FROM chromatin_states",
    (rows) => rows as unknown as ChromRow[],
  );

  let totalBp = 0;
  if (data) {
    for (const row of data) totalBp += row.total_bp;
  }

  useEffect(() => {
    if (data) chart.setData(data);
  }, [data]);

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Chromatin States</h2>
        <p>
          {COLS} distinct chromatin states deciphered from combinatorial histone modification
          patterns using ChromHMM at 200 bp resolution. Stacked bars show the fraction
          of each tissue&apos;s genome annotated to each state.
        </p>
      </div>

      <div className="canvas-frame">
        <div style={{ width: CHART_W, height: CHART_H }}>
          <canvas
            ref={chart.canvasRef}
            style={{ display: "block", width: CHART_W, height: CHART_H }}
          />
        </div>
      </div>

      <div className="grid" style={{ "--grid-min": "11rem", "--grid-gap": "0.375rem" } as React.CSSProperties}>
        {STATE_NAMES.map((sn) => (
          <div key={sn} className="cluster" style={{ "--cluster-gap": "0.375rem" } as React.CSSProperties}>
            <span
              className="legend-swatch"
              style={{ backgroundColor: stateColor(sn) }}
            />
            <span className="text-caption">E{sn} {STATE_LABEL[sn] || `State ${sn}`}</span>
          </div>
        ))}
      </div>

      <p className="text-caption color-muted">
        {totalBp > 0 && (
          <>
            {(totalBp / 1e9).toFixed(1)} Gb of genome annotated across {ROWS} tissues.{" "}
          </>
        )}
        Quiescent state dominates genome-wide. Active states (TSS, enhancers)
        concentrate at promoters and tissue-specific regulatory elements.
        Brain tissues show distinct enhancer profiles compared to mesoderm-derived tissues.
      </p>
    </div>
  );
}
