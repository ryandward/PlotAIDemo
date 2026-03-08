import { useRef, useEffect, useState, useCallback } from "react";
import { TISSUE_CODES, TISSUE_NAMES, HISTONE_MARKS } from "../data/study";
import type { TissueCode } from "../data/study";
import { generateSignal, setupCanvas } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";

const TRACK_W = 800;
const TRACK_H = 64;
const SIGNAL_LEN = 400;
const LABEL_W = 90;
const SIGNAL_W = TRACK_W + LABEL_W;
const RULER_H = 24;
const SIGNAL_H = RULER_H + HISTONE_MARKS.length * TRACK_H;

const PEAK_W = 500;
const PEAK_H = 160;

interface ChipQC {
  tissue_code: string;
  tissue: string;
  histone_mark: string;
  num_peaks_pooled: number;
  mean_size_pooled: number;
  total_reads: number;
  pearson: number;
}

function SignalTrack({
  mark,
  tissue,
  trackIndex,
  peakCount,
}: {
  mark: (typeof HISTONE_MARKS)[number];
  tissue: TissueCode;
  trackIndex: number;
  peakCount: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = TRACK_W + LABEL_W;

  // Scale peak density by real peak count (more peaks = denser signal)
  const density = Math.min(0.08, Math.max(0.005, peakCount / 500_000));

  useEffect(() => {
    if (!ref.current) return;
    const ctx = setupCanvas(ref.current, w, TRACK_H);
    ctx.clearRect(0, 0, w, TRACK_H);

    // Track label
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillStyle = "hsl(30, 20%, 50%)";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(mark.id, LABEL_W - 10, TRACK_H / 2);

    // Deterministic signal shaped by real peak count
    const tissueIdx = TISSUE_CODES.indexOf(tissue);
    const seed = (trackIndex + 1) * 7919 + (tissueIdx + 1) * 104729;
    const signal = generateSignal(SIGNAL_LEN, seed, density);

    const plotX = LABEL_W;
    const plotW = TRACK_W;
    const plotH = TRACK_H - 8;
    const stepW = plotW / SIGNAL_LEN;

    // Filled area
    ctx.fillStyle = mark.color;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.moveTo(plotX, TRACK_H - 4);
    for (let i = 0; i < SIGNAL_LEN; i++) {
      ctx.lineTo(plotX + i * stepW, (TRACK_H - 4) - signal[i] * plotH);
    }
    ctx.lineTo(plotX + plotW, TRACK_H - 4);
    ctx.closePath();
    ctx.fill();

    // Signal line
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = mark.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < SIGNAL_LEN; i++) {
      const x = plotX + i * stepW;
      const y = (TRACK_H - 4) - signal[i] * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Baseline
    ctx.strokeStyle = "hsl(30, 10%, 80%)";
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(plotX, TRACK_H - 4);
    ctx.lineTo(plotX + plotW, TRACK_H - 4);
    ctx.stroke();
  }, [mark, tissue, trackIndex, w, density]);

  return <canvas ref={ref} style={{ display: "block", width: SIGNAL_W, height: TRACK_H }} />;
}

function GenomicRuler() {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = TRACK_W + LABEL_W;

  useEffect(() => {
    if (!ref.current) return;
    const ctx = setupCanvas(ref.current, w, 24);
    ctx.clearRect(0, 0, w, 24);

    const plotX = LABEL_W;
    const plotW = TRACK_W;

    ctx.strokeStyle = "hsl(30, 10%, 75%)";
    ctx.fillStyle = "hsl(30, 20%, 55%)";
    ctx.font = '400 9px "JetBrains Mono", monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    const numTicks = 10;
    for (let i = 0; i <= numTicks; i++) {
      const x = plotX + (i / numTicks) * plotW;
      const bp = Math.round((i / numTicks) * 50);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, i % 5 === 0 ? 8 : 4);
      ctx.stroke();
      if (i % 5 === 0) ctx.fillText(`${bp} kb`, x, 10);
    }
  }, [w]);

  return <canvas ref={ref} style={{ display: "block", width: SIGNAL_W, height: RULER_H }} />;
}

function PeakCountCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef<{ data: ChipQC[]; tissue: TissueCode }>({ data: [], tissue: "LI" });
  const animatorRef = useRef<SpringAnimator | null>(null);
  const marks = HISTONE_MARKS;

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { data, tissue } = dataRef.current;
    const ctx = setupCanvas(canvas, PEAK_W, PEAK_H);
    ctx.clearRect(0, 0, PEAK_W, PEAK_H);
    if (data.length === 0) return;

    const barW = 60;
    const gap = 20;
    const startX = 40;
    const barMaxH = 120;

    for (let i = 0; i < marks.length; i++) {
      const x = startX + i * (barW + gap);
      const barH = positions[i] * barMaxH;

      ctx.fillStyle = marks[i].color;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.roundRect(x, PEAK_H - 20 - barH, barW, barH, [4, 4, 0, 0]);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Label
      ctx.fillStyle = "hsl(30, 20%, 45%)";
      ctx.font = '500 9px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(marks[i].id, x + barW / 2, PEAK_H - 14);

      // Value
      const entry = data.find(
        (d) => d.tissue_code === tissue && d.histone_mark === marks[i].key,
      );
      if (entry) {
        ctx.fillStyle = "hsl(30, 40%, 25%)";
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textBaseline = "bottom";
        ctx.fillText(
          (entry.num_peaks_pooled / 1000).toFixed(0) + "K",
          x + barW / 2,
          PEAK_H - 22 - barH,
        );
      }
    }
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(marks.length, paint);
    return () => { animatorRef.current?.dispose(); };
  }, [paint]);

  return {
    canvasRef,
    setData(data: ChipQC[], tissue: TissueCode) {
      dataRef.current = { data, tissue };
      if (!animatorRef.current) return;
      let maxPeaks = 0;
      for (const d of data) {
        if (d.num_peaks_pooled > maxPeaks) maxPeaks = d.num_peaks_pooled;
      }
      if (maxPeaks === 0) maxPeaks = 1;

      const values = marks.map((m) => {
        const entry = data.find(
          (d) => d.tissue_code === tissue && d.histone_mark === m.key,
        );
        return entry ? entry.num_peaks_pooled / maxPeaks : 0;
      });
      animatorRef.current.setNormalized(values);
    },
  };
}

export function HistoneMarks() {
  const [tissue, setTissue] = useState<TissueCode>("LI");

  const peakChart = PeakCountCanvas();

  const { data: chipData } = useQuery<ChipQC[]>(
    `SELECT
      tissue_code, tissue, histone_mark,
      AVG("num_peaks (pooled_optimal)")::DOUBLE AS num_peaks_pooled,
      AVG("mean_size (pooled_optimal)")::DOUBLE AS mean_size_pooled,
      SUM(total_reads)::DOUBLE AS total_reads,
      AVG("Pearson correlation")::DOUBLE AS pearson
    FROM chip_seq_qc
    WHERE histone_mark IS NOT NULL
    GROUP BY tissue_code, tissue, histone_mark`,
    (rows) => rows as unknown as ChipQC[],
  );

  // Get peak counts for current tissue to shape signal tracks
  const peakCounts: Record<string, number> = {};
  if (chipData) {
    for (const d of chipData) {
      if (d.tissue_code === tissue) {
        peakCounts[d.histone_mark] = d.num_peaks_pooled;
      }
    }
  }

  useEffect(() => {
    if (chipData) peakChart.setData(chipData, tissue);
  }, [chipData, tissue]);

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Histone Mark Profiling</h2>
        <p>
          Five histone modifications mapped genome-wide by ChIP-seq.
          Peak counts and signal shapes reflect real QC metrics from
          Son et al. 2023 — {chipData ? chipData.length : "..."} tissue-mark combinations.
        </p>
      </div>

      <div className="cluster">
        {TISSUE_CODES.map((tc) => (
          <button
            key={tc}
            className="badge hover-glass"
            data-state={tc === tissue ? "active" : undefined}
            onClick={() => setTissue(tc)}
          >
            {TISSUE_NAMES[tc]}
          </button>
        ))}
      </div>

      <div className="canvas-frame">
        <div className="stack" style={{ "--stack-gap": "0", width: SIGNAL_W, height: SIGNAL_H } as React.CSSProperties}>
          <GenomicRuler />
          {HISTONE_MARKS.map((mark, i) => (
            <SignalTrack
              key={mark.id}
              mark={mark}
              tissue={tissue}
              trackIndex={i}
              peakCount={peakCounts[mark.key] ?? 50000}
            />
          ))}
        </div>
      </div>

      <div className="canvas-frame">
        <div className="text-caption weight-medium" style={{ paddingInline: "0.5rem" }}>
          Pooled optimal peaks — {TISSUE_NAMES[tissue]}
        </div>
        <div style={{ width: PEAK_W, height: PEAK_H }}>
          <canvas
            ref={peakChart.canvasRef}
            style={{ display: "block", width: PEAK_W, height: PEAK_H }}
          />
        </div>
      </div>

      <div className="cluster" style={{ "--cluster-gap": "1.5rem" } as React.CSSProperties}>
        {HISTONE_MARKS.map((mark) => (
          <div key={mark.id} className="cluster" style={{ "--cluster-gap": "0.375rem" } as React.CSSProperties}>
            <span
              className="legend-swatch"
              style={{ backgroundColor: mark.color }}
            />
            <span className="text-caption">
              <strong>{mark.id}</strong> {mark.role}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
