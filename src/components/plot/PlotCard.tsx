import { useState, type ReactNode } from "react";
import { DataTable, type Column } from "../ui/DataTable";
import { Segmented } from "../ui/controls";

export interface TableTwin<R> {
  caption: string;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
}

interface PlotCardProps<R> {
  title: string;
  subtitle?: ReactNode;
  /** Controls that belong to this plot: a tab switch, a scale toggle. */
  actions?: ReactNode;
  /** The same data as rows, so no value is reachable only by hovering. */
  table?: TableTwin<R>;
  /** Legend and caption, under the plot. */
  footer?: ReactNode;
  /** The query behind the plot failed. Shown in words: an empty plot explains nothing. */
  error?: Error | null;
  children: ReactNode;
}

const VIEWS = [
  { value: "chart", label: "Chart" },
  { value: "table", label: "Table" },
] as const;

type View = (typeof VIEWS)[number]["value"];

/**
 * The container every plot sits in: a title, the plot, and its table twin.
 *
 * Chart and table are both mounted and laid over one box that the chart
 * sizes, so switching between them never changes the card's height and the
 * canvas keeps its state.
 */
export function PlotCard<R>({ title, subtitle, actions, table, footer, error = null, children }: PlotCardProps<R>) {
  const [view, setView] = useState<View>("chart");

  // Laid over the plot's own box, not added under it: a card that grows
  // when its query fails would push everything below it down the page.
  const failure = error ? (
    <div className="plot-card__error" role="alert">
      <p className="plot-card__error-title">
        <span className="status-dot" data-status="error" />
        This plot could not load its data
      </p>
      <p>{error.message}</p>
    </div>
  ) : null;

  const toggle = table ? <Segmented label="Show as" value={view} options={VIEWS} onChange={setView} /> : null;
  const twin = table ? (
    <div className="plot-card__table" inert={view !== "table"}>
      <DataTable caption={table.caption} columns={table.columns} rows={table.rows} rowKey={table.rowKey} />
    </div>
  ) : null;

  return (
    <figure className="card plot-card" data-view={view}>
      <figcaption className="plot-card__head">
        <div className="plot-card__titles">
          <h2 className="plot-card__title">{title}</h2>
          <div className="plot-card__subtitle">{subtitle}</div>
        </div>
        <div className="plot-card__actions">
          {actions}
          {toggle}
        </div>
      </figcaption>
      <div className="plot-card__body">
        <div className="plot-card__chart" inert={view !== "chart"}>
          {children}
        </div>
        {twin}
        {failure}
      </div>
      <div className="plot-card__foot">{footer}</div>
    </figure>
  );
}
