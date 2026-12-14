import { useMemo, useState } from "react";
import type { HeatmapBlock } from "../lib/agent";
import { formatCompact } from "../lib/plot/scale";
import { matrixSpec, type MatrixCell } from "../plots/matrix";
import { MatrixHeader } from "./plot/MatrixHeader";
import { Plot, type TooltipData } from "./plot/Plot";

const GUTTER = 104;
const PAD_RIGHT = 40;
const ROW_HEIGHT = 22;

function formatValue(value: number): string {
  if (Math.abs(value) >= 100) return formatCompact(value);
  return Math.abs(value) >= 1 ? value.toFixed(1) : value.toFixed(2);
}

/**
 * A heatmap the advisor asked for, drawn inline in the transcript.
 *
 * It is the same matrix plot the Expression view uses, so it has the same
 * hover readout, keyboard access and theme. Values are normalized to the
 * block's own range, since the advisor can chart anything.
 */
export function ClaudeHeatmap({ block }: { block: HeatmapBlock }) {
  const [activeColumn, setActiveColumn] = useState(-1);
  const data = block.data;
  const columns = block.columns;

  const input = useMemo(() => {
    if (!data || !columns || data.length === 0 || columns.length === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    for (const row of data) {
      for (const column of columns) {
        const value = row.values[column];
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    const range = max - min || 1;
    const values = new Float64Array(data.length * columns.length);
    data.forEach((row, r) => {
      columns.forEach((column, c) => {
        values[r * columns.length + c] = (row.values[column] - min) / range;
      });
    });
    return { values, labels: data.map((row) => row.label), min, max };
  }, [data, columns]);

  if (!input || !data || !columns) return null;

  const spec = matrixSpec({
    rowLabels: input.labels,
    cols: columns.length,
    values: input.values,
    ramp: "seq",
    gutter: GUTTER,
    padRight: PAD_RIGHT,
    rowHeight: ROW_HEIGHT,
    cellMax: 48,
  });

  const tooltip = (cell: MatrixCell): TooltipData | null => {
    const row = data[cell.row];
    const column = columns[cell.col];
    if (!row || column === undefined) return null;
    return { title: row.label, rows: [{ label: column, value: formatValue(row.values[column]) }] };
  };

  return (
    <figure className="tool-card__section advisor__figure">
      <figcaption className="tool-card__title">{block.title}</figcaption>
      <Plot
        spec={spec}
        layoutDeps={[input]}
        label={block.title}
        tooltip={tooltip}
        onActiveChange={(cell) => setActiveColumn(cell ? cell.col : -1)}
        header={<MatrixHeader labels={columns} gutter={GUTTER} padRight={PAD_RIGHT} cellMax={48} activeIndex={activeColumn} />}
      />
      <span className="caption">
        Scaled from {formatValue(input.min)} to {formatValue(input.max)}
      </span>
    </figure>
  );
}
