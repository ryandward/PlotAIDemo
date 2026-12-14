import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PlotView, type Mark, type PlotSpec } from "../../lib/plot/PlotView";

/** What a tooltip row is keyed with: a chromatin state or a named series. */
export interface SwatchKey {
  state?: number;
  series?: string;
  /** The swatch mirrors its mark: a dot for a dot plot. Square when omitted. */
  shape?: "dot";
}

export interface TooltipRow extends SwatchKey {
  label: string;
  value: string;
}

export interface TooltipData {
  title: string;
  rows?: TooltipRow[];
  note?: string;
}

interface PlotProps<S, M extends Mark> {
  spec: PlotSpec<S, M>;
  /** A change to any of these recomputes the plot's geometry. Keep the length fixed. */
  layoutDeps: readonly unknown[];
  /** A change to any of these repaints without relayout. Keep the length fixed. */
  paintDeps?: readonly unknown[];
  /** Names the plot for a screen reader. */
  label: string;
  /** What to show for a hovered or focused mark. */
  tooltip: (mark: M) => TooltipData | null;
  onSelect?: (mark: M) => void;
  /** Tells the caller which mark is hovered or focused, for linked highlights. */
  onActiveChange?: (mark: M | null) => void;
  /** A query is in flight: the plot holds its last frame, dimmed. */
  pending?: boolean;
  /** Drawn above the canvas inside the plot: a sticky column header, for one. */
  header?: ReactNode;
}

function Swatch({ state, series, shape }: SwatchKey) {
  if (state === undefined && series === undefined) return null;
  return <span className="swatch" data-state={state} data-series={series} data-shape={shape} />;
}

function describe(tip: TooltipData): string {
  const rows = (tip.rows ?? []).map((row) => `${row.label} ${row.value}`);
  return [tip.title, ...rows, tip.note ?? ""].filter(Boolean).join(". ");
}

const NO_DEPS: readonly unknown[] = [];

/**
 * A canvas plot with its tooltip.
 *
 * The component is the thin React side of a PlotView: it owns the elements,
 * hands the view the latest spec, and renders tooltip content when the active
 * mark changes. Pointer movement never re-renders it: the view writes the
 * tooltip's position straight to the element.
 */
export function Plot<S, M extends Mark>({
  spec,
  layoutDeps,
  paintDeps = NO_DEPS,
  label,
  tooltip,
  onSelect,
  onActiveChange,
  pending = false,
  header,
}: PlotProps<S, M>) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<PlotView<S, M> | null>(null);
  const [active, setActive] = useState<{ mark: M; keyboard: boolean } | null>(null);

  // The view calls back long after the render that created it, so it reads
  // the handlers through a ref that every render refreshes.
  const latest = useRef({ spec, onSelect, onActiveChange });
  latest.current = { spec, onSelect, onActiveChange };

  useEffect(() => {
    const canvas = canvasRef.current;
    const host = hostRef.current;
    if (!canvas || !host) return;
    const view = new PlotView<S, M>(canvas, host, latest.current.spec, {
      onActive: (mark, keyboard) => {
        setActive(mark ? { mark, keyboard } : null);
        latest.current.onActiveChange?.(mark);
      },
      onSelect: (mark) => latest.current.onSelect?.(mark),
      tooltip: () => tipRef.current,
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // The spec is a fresh object every render (its functions close over the
  // data), so it cannot be an effect dependency itself. The caller names
  // what its geometry and its paint depend on instead.
  useEffect(() => {
    viewRef.current?.setSpec(spec);
    viewRef.current?.relayout();
  }, layoutDeps);

  useEffect(() => {
    viewRef.current?.setSpec(spec);
    viewRef.current?.repaint();
  }, paintDeps);

  const tip = active ? tooltip(active.mark) : null;
  // The last content stays in the element while it fades out, so the box
  // does not collapse on its way to invisible.
  const shownRef = useRef<TooltipData | null>(null);
  if (tip) shownRef.current = tip;
  const shown = shownRef.current;

  // New content changes the tooltip's size, which changes where it fits, so
  // it is placed again after every render that could have changed it.
  useLayoutEffect(() => {
    viewRef.current?.placeTooltip();
  });

  const rows = shown?.rows ?? [];
  const title = shown?.title ?? "";
  const note = shown?.note ?? "";
  // A keyboard reader gets in words what a sighted one gets in the tooltip.
  const announcement = tip && active?.keyboard ? describe(tip) : "";
  const cursor = spec.gestures ? "grab" : onSelect ? "pointer" : undefined;

  return (
    <div className="plot" ref={hostRef} data-pending={pending}>
      {header}
      <canvas
        ref={canvasRef}
        className="plot__canvas"
        tabIndex={0}
        role="img"
        aria-label={label}
        data-cursor={cursor}
      />
      <span className="visually-hidden" role="status">{announcement}</span>
      {createPortal(
        <div ref={tipRef} className="tooltip-content plot-tooltip" data-show={tip !== null} role="presentation">
          <div className="plot-tooltip__title">{title}</div>
          <div className="plot-tooltip__rows">
            {rows.map((row) => (
              <Fragment key={row.label}>
                <span className="plot-tooltip__key">
                  <Swatch state={row.state} series={row.series} shape={row.shape} />
                  {row.label}
                </span>
                <span className="plot-tooltip__value">{row.value}</span>
              </Fragment>
            ))}
          </div>
          <div className="plot-tooltip__note">{note}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}
