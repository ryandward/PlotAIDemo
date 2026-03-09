import { useRef, useEffect } from "react";
import { viridisColor, viridisTextColor, setupCanvas } from "../lib/canvas";
import type { HeatmapBlock } from "../lib/useAnalystAgent";

const COL_HEADER_H = 56;
const LABEL_PAD = 6;
const MIN_CELL = 24;
const MAX_CELL = 40;

export function ClaudeHeatmap({ block }: { block: HeatmapBlock }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!block.data || !block.columns || !canvasRef.current || !wrapRef.current) return;
    const { data, columns } = block;
    if (data.length === 0 || columns.length === 0) return;

    // Measure available width
    const availW = wrapRef.current.clientWidth;

    // Measure longest label to size the label column
    const measure = document.createElement("canvas").getContext("2d")!;
    measure.font = "10px system-ui, sans-serif";
    let maxLabelW = 0;
    for (const row of data) {
      const w = measure.measureText(row.label.length > 18 ? row.label.slice(0, 17) + "\u2026" : row.label).width;
      if (w > maxLabelW) maxLabelW = w;
    }
    const labelW = Math.ceil(maxLabelW) + LABEL_PAD * 2;

    // Compute cell size to fill width
    const cellSpace = availW - labelW;
    const cell = Math.max(MIN_CELL, Math.min(MAX_CELL, Math.floor(cellSpace / columns.length)));

    const width = labelW + columns.length * cell;
    const height = COL_HEADER_H + data.length * cell;

    const ctx = setupCanvas(canvasRef.current, width, height);

    // Normalization
    let min = Infinity;
    let max = -Infinity;
    for (const row of data) {
      for (const col of columns) {
        const v = row.values[col];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    const range = max - min || 1;

    ctx.clearRect(0, 0, width, height);

    // Column headers (rotated)
    ctx.font = "10px system-ui, sans-serif";
    ctx.fillStyle = "hsl(220, 20%, 30%)";
    ctx.textAlign = "left";
    for (let c = 0; c < columns.length; c++) {
      const x = labelW + c * cell + cell / 2;
      ctx.save();
      ctx.translate(x, COL_HEADER_H - 4);
      ctx.rotate(-Math.PI / 3);
      ctx.fillText(columns[c], 0, 0);
      ctx.restore();
    }

    // Rows
    ctx.textBaseline = "middle";
    for (let r = 0; r < data.length; r++) {
      const y = COL_HEADER_H + r * cell;

      // Label
      ctx.fillStyle = "hsl(220, 20%, 30%)";
      ctx.textAlign = "right";
      ctx.font = "10px system-ui, sans-serif";
      const label = data[r].label.length > 18
        ? data[r].label.slice(0, 17) + "\u2026"
        : data[r].label;
      ctx.fillText(label, labelW - LABEL_PAD, y + cell / 2);

      // Cells
      for (let c = 0; c < columns.length; c++) {
        const x = labelW + c * cell;
        const v = data[r].values[columns[c]];
        const t = (v - min) / range;

        ctx.fillStyle = viridisColor(t);
        ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);

        ctx.fillStyle = viridisTextColor(t);
        ctx.textAlign = "center";
        const fontSize = cell >= 30 ? 10 : 8;
        ctx.font = `${fontSize}px system-ui, sans-serif`;
        const display = v >= 1000 ? `${(v / 1000).toFixed(1)}k`
          : v >= 100 ? Math.round(v).toString()
          : v >= 1 ? v.toFixed(1)
          : v.toFixed(2);
        ctx.fillText(display, x + cell / 2, y + cell / 2);
      }
    }
  }, [block.data, block.columns]);

  if (!block.data || block.data.length === 0) return null;

  return (
    <div className="advisor__heatmap" ref={wrapRef}>
      <div className="advisor__heatmap-title">{block.title}</div>
      <canvas ref={canvasRef} style={{ background: "none" }} />
    </div>
  );
}
