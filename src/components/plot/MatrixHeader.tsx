interface MatrixHeaderProps {
  labels: readonly string[];
  /** Width of the row-label gutter, the same number the matrix was given. */
  gutter: number;
  /** Room on the right, the same number the matrix was given. */
  padRight: number;
  /** The column-width cap, the same number the matrix was given. */
  cellMax?: number;
  /** The column of the hovered cell, or -1. */
  activeIndex: number;
}

/**
 * Column labels for a matrix plot.
 *
 * DOM and not canvas, so the header can stick to the top of the scroller
 * while a tall heatmap scrolls under it. It is a grid with the matrix's own
 * gutter and column count, so its columns land on the canvas's columns
 * without measuring it. Labels are set at an angle: eleven tissue names do
 * not fit side by side at the widths this plot usually gets.
 */
export function MatrixHeader({ labels, gutter, padRight, cellMax, activeIndex }: MatrixHeaderProps) {
  const track = cellMax ? `minmax(0, ${cellMax}px)` : "minmax(0, 1fr)";
  return (
    <div
      className="matrix-header plot__sticky"
      aria-hidden="true"
      style={{
        paddingLeft: gutter,
        paddingRight: padRight,
        gridTemplateColumns: `repeat(${labels.length}, ${track})`,
      }}
    >
      {labels.map((label, index) => (
        <div key={label} className="matrix-header__cell" data-active={index === activeIndex}>
          <span className="matrix-header__label">{label}</span>
        </div>
      ))}
    </div>
  );
}
