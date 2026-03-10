import { useRef, useEffect, useState, useCallback, useMemo } from "react";
import { StableCounter } from "stablekit.ts";
import {
  HistoneProfiler,
  type ProfilerControl,
  type ProfilerPanel,
  type ProfilerColumn,
  type ProfilerLegendItem,
} from "../components/HistoneProfiler";
import { TISSUE_CODES, TISSUE_NAMES, HISTONE_MARKS, STUDY_STATS } from "../data/study";
import type { TissueCode } from "../data/study";
import { CELL_STEP } from "../components/Heatmap";
import { generateSignal, getLabelColor, setupCanvas } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";
import { ticker } from "../lib/AnimationTicker";

// ── Geometry ──

const MARKS = HISTONE_MARKS;
const MARK_COUNT = MARKS.length;

const TRACK_W = TISSUE_CODES.length * CELL_STEP;
const TRACK_H = 64;
const SIGNAL_LEN = 400;

const BAR_H = TRACK_H;
const BAR_MAX_W = TRACK_W;

// ── Data types ──

interface ChipQC {
  tissue_code: string;
  tissue: string;
  histone_mark: string;
  num_peaks_pooled: number;
  mean_size_pooled: number;
  total_reads: number;
  pearson: number;
}

// ── SQL ──

const CHIP_SQL = `
  SELECT
    tissue_code, tissue, histone_mark,
    AVG("num_peaks (pooled_optimal)")::DOUBLE AS num_peaks_pooled,
    AVG("mean_size (pooled_optimal)")::DOUBLE AS mean_size_pooled,
    SUM(total_reads)::DOUBLE AS total_reads,
    AVG("Pearson correlation")::DOUBLE AS pearson
  FROM chip_seq_qc
  WHERE histone_mark IS NOT NULL
    AND histone_mark != 'Input'
  GROUP BY tissue_code, tissue, histone_mark`;

const transformChip = (rows: Record<string, unknown>[]) => rows as unknown as ChipQC[];

// ── Signal track canvas (per mark, no label — label is in the grid) ──

function SignalTrackCanvas({
  mark,
  tissue,
  trackIndex,
  peakCount,
}: {
  mark: (typeof MARKS)[number];
  tissue: TissueCode;
  trackIndex: number;
  peakCount: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const density = Math.min(0.08, Math.max(0.005, peakCount / 500_000));

  useEffect(() => {
    if (!ref.current) return;
    const ctx = setupCanvas(ref.current, TRACK_W, TRACK_H);
    ctx.clearRect(0, 0, TRACK_W, TRACK_H);

    const tissueIdx = TISSUE_CODES.indexOf(tissue);
    const seed = (trackIndex + 1) * 7919 + (tissueIdx + 1) * 104729;
    const signal = generateSignal(SIGNAL_LEN, seed, density);

    const plotH = TRACK_H - 8;
    const stepW = TRACK_W / SIGNAL_LEN;

    // Filled area
    ctx.fillStyle = mark.color;
    ctx.globalAlpha = 0.25;
    ctx.beginPath();
    ctx.moveTo(0, TRACK_H - 4);
    for (let i = 0; i < SIGNAL_LEN; i++) {
      ctx.lineTo(i * stepW, (TRACK_H - 4) - signal[i] * plotH);
    }
    ctx.lineTo(TRACK_W, TRACK_H - 4);
    ctx.closePath();
    ctx.fill();

    // Signal line
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = mark.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < SIGNAL_LEN; i++) {
      const x = i * stepW;
      const y = (TRACK_H - 4) - signal[i] * plotH;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Baseline
    ctx.strokeStyle = "var(--color-border, hsl(30,10%,80%))";
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, TRACK_H - 4);
    ctx.lineTo(TRACK_W, TRACK_H - 4);
    ctx.stroke();
  }, [mark, tissue, trackIndex, density]);

  return <canvas ref={ref} style={{ display: "block", width: TRACK_W, height: TRACK_H }} />;
}

// ── Column definitions (genomic ticks / peak count ticks) ──

const GENOMIC_TICKS = 10;
const GENOMIC_COLUMNS: ProfilerColumn[] = Array.from({ length: GENOMIC_TICKS + 1 }, (_, i) => ({
  key: `bp-${i}`,
  label: `${Math.round((i / GENOMIC_TICKS) * 50)} kb`,
}));
const COL_ANGLE_RAD = (60 * Math.PI) / 180;
const CHAR_W = 7;
const longestColLabel = GENOMIC_COLUMNS.reduce((a, b) => a.label.length >= b.label.length ? a : b).label;
const COL_LABEL_H = Math.ceil((longestColLabel.length + 1) * CHAR_W * Math.sin(COL_ANGLE_RAD)) + 8;

const PEAK_TICKS = 5;
function peakColumns(maxPeaks: number): ProfilerColumn[] {
  return Array.from({ length: PEAK_TICKS + 1 }, (_, i) => {
    const count = (i / PEAK_TICKS) * maxPeaks;
    const label = count >= 1_000_000
      ? (count / 1_000_000).toFixed(1) + "M"
      : (count / 1_000).toFixed(0) + "K";
    return { key: `pk-${i}`, label };
  });
}

// ── Spring-animated peak bar chart (horizontal bars, one per mark row) ──

function usePeakBars() {
  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>(new Array(MARK_COUNT).fill(null));
  const dataRef = useRef<{ data: ChipQC[]; tissue: TissueCode }>({ data: [], tissue: "LI" });
  const animatorRef = useRef<SpringAnimator | null>(null);
  const flashRef = useRef<{ index: number; scale: number; vel: number } | null>(null);
  const flashTickRef = useRef<((now: number) => boolean) | null>(null);

  const paint = useCallback((positions: Float64Array) => {
    const { data, tissue } = dataRef.current;
    const flash = flashRef.current;

    for (let i = 0; i < MARK_COUNT; i++) {
      const canvas = canvasRefs.current[i];
      if (!canvas) continue;
      const ctx = setupCanvas(canvas, TRACK_W, BAR_H);
      ctx.clearRect(0, 0, TRACK_W, BAR_H);

      const barW = positions[i] * BAR_MAX_W;
      const isFlash = flash && flash.index === i;
      const scale = isFlash ? flash.scale : 1;
      const h = BAR_H * 0.6 * scale;
      const yOff = (BAR_H - h) / 2;

      ctx.fillStyle = MARKS[i].color;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.roundRect(0, yOff, barW * scale, h, [0, 4, 4, 0]);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Value label
      const entry = data.find(
        (d) => d.tissue_code === tissue && d.histone_mark === MARKS[i].key,
      );
      if (entry && barW > 30) {
        ctx.fillStyle = getLabelColor();
        ctx.font = '500 14px "JetBrains Mono", monospace';
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          (entry.num_peaks_pooled / 1000).toFixed(0) + "K",
          barW * scale + 8,
          BAR_H / 2,
        );
      }
    }
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(MARK_COUNT, paint);
    return () => {
      animatorRef.current?.dispose();
      if (flashTickRef.current) ticker.unsubscribe(flashTickRef.current);
    };
  }, [paint]);

  return {
    setRef(index: number, el: HTMLCanvasElement | null) {
      canvasRefs.current[index] = el;
      if (el) animatorRef.current?.repaint();
    },
    setData(data: ChipQC[], tissue: TissueCode) {
      dataRef.current = { data, tissue };
      if (!animatorRef.current) return;
      let maxPeaks = 0;
      for (const d of data) {
        if (d.num_peaks_pooled > maxPeaks) maxPeaks = d.num_peaks_pooled;
      }
      if (maxPeaks === 0) maxPeaks = 1;

      const values = MARKS.map((m) => {
        const entry = data.find(
          (d) => d.tissue_code === tissue && d.histone_mark === m.key,
        );
        return entry ? entry.num_peaks_pooled / maxPeaks : 0;
      });
      animatorRef.current.setNormalized(values);
    },
    replay() {
      animatorRef.current?.replay();
    },
    flashBar(index: number) {
      if (flashTickRef.current) ticker.unsubscribe(flashTickRef.current);
      flashRef.current = { index, scale: 1, vel: 4 };
      let lastTime = 0;
      const tick = (now: number): boolean => {
        const f = flashRef.current;
        if (!f) return false;
        if (lastTime === 0) { lastTime = now; return true; }
        const dt = Math.min((now - lastTime) / 1000, 0.064);
        lastTime = now;
        const displacement = 1 - f.scale;
        f.vel += (180 * displacement - 14 * f.vel) * dt;
        f.scale += f.vel * dt;
        if (Math.abs(f.vel) < 0.01 && Math.abs(displacement) < 0.005) {
          flashRef.current = null;
        }
        animatorRef.current?.repaint();
        return !!flashRef.current;
      };
      flashTickRef.current = tick;
      ticker.subscribe(tick);
    },
  };
}

// ── Longest mark label for column sizing ──


// ── Component ──

interface HistoneMarksProps {
  onAdvisorMessage?: (text: string) => void;
}

export function HistoneMarks({ onAdvisorMessage }: HistoneMarksProps) {
  const [tissue, setTissue] = useState<TissueCode>("LI");

  const peakBars = usePeakBars();

  const { data: chipData } = useQuery<ChipQC[]>(CHIP_SQL, transformChip);

  // Peak counts per mark for current tissue
  const peakCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    if (chipData) {
      for (const d of chipData) {
        if (d.tissue_code === tissue) counts[d.histone_mark] = d.num_peaks_pooled;
      }
    }
    return counts;
  }, [chipData, tissue]);

  // Tissue summary stats
  const tissueStats = useMemo(() => {
    if (!chipData) return null;
    const rows = chipData.filter((d) => d.tissue_code === tissue);
    const totalPeaks = rows.reduce((s, d) => s + d.num_peaks_pooled, 0);
    const avgPearson = rows.length > 0
      ? rows.reduce((s, d) => s + d.pearson, 0) / rows.length
      : 0;
    return { totalPeaks, avgPearson, markCount: rows.length };
  }, [chipData, tissue]);

  // Max peaks across all marks (for bar chart axis)
  const maxPeaks = useMemo(() => {
    if (!chipData) return 200_000;
    let max = 0;
    for (const d of chipData) {
      if (d.tissue_code === tissue && d.num_peaks_pooled > max) max = d.num_peaks_pooled;
    }
    return max || 200_000;
  }, [chipData, tissue]);

  // Push data to animated bar chart
  useEffect(() => {
    if (chipData) peakBars.setData(chipData, tissue);
  }, [chipData, tissue]);

  function handleBarClick(markIndex: number) {
    peakBars.flashBar(markIndex);
    if (!onAdvisorMessage || !chipData) return;
    const mark = MARKS[markIndex];
    const entry = chipData.find(
      (d) => d.tissue_code === tissue && d.histone_mark === mark.key,
    );
    if (!entry) return;
    onAdvisorMessage(
      `Let's examine ${mark.id} (${mark.role}) in ${TISSUE_NAMES[tissue]}.\n` +
      `Peak count: ${entry.num_peaks_pooled.toLocaleString()}, mean peak size: ${entry.mean_size_pooled.toFixed(0)} bp, ` +
      `replicate Pearson r: ${entry.pearson.toFixed(3)}, total reads: ${(entry.total_reads / 1e6).toFixed(1)}M.\n` +
      `What does this ${mark.id} profile tell us about ${TISSUE_NAMES[tissue]}? ` +
      `How does peak count relate to the tissue's known biology?`
    );
  }

  // ── Build panel specs ──

  const signalPanel: ProfilerPanel = {
    tab: "signal",
    label: "Signal Tracks",
    columns: GENOMIC_COLUMNS,
    columnLabelHeight: COL_LABEL_H,
    tracks: MARKS.map((mark, i) => ({
      key: mark.id,
      label: mark.id,
      height: TRACK_H,
      content: (
        <SignalTrackCanvas
          mark={mark}
          tissue={tissue}
          trackIndex={i}
          peakCount={peakCounts[mark.key] ?? 50000}
        />
      ),
    })),
  };

  const peakPanel: ProfilerPanel = {
    tab: "peaks",
    label: "Peak Counts",
    columns: peakColumns(maxPeaks),
    columnLabelHeight: COL_LABEL_H,
    onBecomeActive: () => peakBars.replay(),
    tracks: MARKS.map((mark, i) => ({
      key: mark.id,
      label: mark.id,
      height: BAR_H,
      content: (
        <canvas
          ref={(el) => peakBars.setRef(i, el)}
          onClick={() => handleBarClick(i)}
          style={{ display: "block", width: TRACK_W, height: BAR_H, cursor: "crosshair" }}
        />
      ),
    })),
  };

  // ── Controls ──

  const controls: ProfilerControl[] = [
    {
      type: "select",
      label: "Tissue",
      value: tissue,
      options: TISSUE_CODES.map((tc) => ({ value: tc, label: TISSUE_NAMES[tc] })),
      onChange: (val) => {
        const tc = val as TissueCode;
        setTissue(tc);
        if (onAdvisorMessage) {
          onAdvisorMessage(
            `User selected ${TISSUE_NAMES[tc]} for histone mark profiling. ` +
            `How does the chromatin landscape of ${TISSUE_NAMES[tc]} compare to other tissues? ` +
            `Which histone marks are expected to be most/least enriched?`
          );
        }
      },
    },
    {
      type: "metric",
      label: "Total Peaks",
      value: tissueStats ? (tissueStats.totalPeaks / 1000).toFixed(0) + "K" : "...",
      reserve: "999K",
    },
    {
      type: "metric",
      label: "Concordance",
      value: tissueStats ? `r = ${tissueStats.avgPearson.toFixed(2)}` : "...",
      reserve: "r = 0.99",
    },
  ];

  // ── Legend ──

  const legend: ProfilerLegendItem[] = MARKS.map((m) => ({
    color: m.color,
    id: m.id,
    label: m.role,
  }));

  return (
    <HistoneProfiler
      header={
        <div className="stack" style={{ "--stack-gap": "var(--space-block)" } as React.CSSProperties}>
          <div>
            <h2>Histone Marks</h2>
            <p>
              Five histone modifications mapped genome-wide by ChIP-seq across{" "}
              {STUDY_STATS.tissues} tissues. Peak counts and signal shapes driven by real
              QC metrics from Son et al. 2023.
            </p>
          </div>
          <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
            <div>
              <div className="stat-value">{STUDY_STATS.histoneMarks}</div>
              <div className="stat-label">Histone Marks</div>
            </div>
            <div>
              <StableCounter className="stat-value" value={chipData ? chipData.length : "..."} reserve="55" />
              <div className="stat-label">Tissue–Mark Pairs</div>
            </div>
            <div>
              <StableCounter
                className="stat-value"
                value={tissueStats ? (tissueStats.totalPeaks / 1000).toFixed(0) + "K" : "..."}
                reserve="999K"
              />
              <div className="stat-label">Total Peaks ({TISSUE_NAMES[tissue]})</div>
            </div>
          </div>
        </div>
      }
      panels={[signalPanel, peakPanel]}
      dataColumnWidth={TRACK_W}
      longestRowLabel={Object.values(TISSUE_NAMES).reduce((a, b) => a.length >= b.length ? a : b, "")}
      controls={controls}
      legend={legend}
      hint="Click any peak bar to ask the advisor. Use the tissue dropdown to compare marks across tissues."
    />
  );
}
