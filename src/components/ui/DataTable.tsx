import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { LuArrowUp } from "react-icons/lu";

export interface Column<R> {
  key: string;
  label: string;
  /** Right-aligned, monospaced, tabular: a column of numbers that must line up. */
  numeric?: boolean;
  /** The plain value the column sorts by. */
  value: (row: R) => string | number;
  /** What the cell shows. Defaults to the value. */
  render?: (row: R) => ReactNode;
  /** Hug the content instead of sharing the leftover width. */
  collapse?: boolean;
}

type Direction = "ascending" | "descending";

interface DataTableProps<R> {
  /** Names the table for a screen reader. */
  caption: string;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  initialSort?: { key: string; direction: Direction };
  /** Makes each row a control: click or Enter selects it. */
  onRowSelect?: (row: R) => void;
  selectedKey?: string | null;
}

function compare(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

function cellContent<R>(column: Column<R>, row: R): ReactNode {
  return column.render ? column.render(row) : column.value(row);
}

function cellClass(column: { numeric?: boolean; collapse?: boolean }): string | undefined {
  const names: string[] = [];
  if (column.numeric) names.push("tbl-num");
  if (column.collapse) names.push("tbl-col-collapse");
  return names.length > 0 ? names.join(" ") : undefined;
}

/**
 * A sortable table. It is real text: selectable, readable by a screen reader,
 * and it wraps instead of truncating. Every chart's table view is one of
 * these, and so are the tables that are the point of a page.
 */
export function DataTable<R>({ caption, columns, rows, rowKey, initialSort, onRowSelect, selectedKey = null }: DataTableProps<R>) {
  const [sort, setSort] = useState<{ key: string; direction: Direction } | null>(initialSort ?? null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const column = columns.find((candidate) => candidate.key === sort.key);
    if (!column) return rows;
    const sign = sort.direction === "ascending" ? 1 : -1;
    return [...rows].sort((a, b) => sign * compare(column.value(a), column.value(b)));
  }, [rows, columns, sort]);

  function toggle(key: string): void {
    setSort((current) =>
      current && current.key === key
        ? { key, direction: current.direction === "ascending" ? "descending" : "ascending" }
        : { key, direction: "ascending" },
    );
  }

  function onRowKey(event: KeyboardEvent<HTMLTableRowElement>, row: R): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onRowSelect?.(row);
  }

  const rowClass = onRowSelect ? "row-action" : undefined;
  const rowTabIndex = onRowSelect ? 0 : undefined;

  return (
    <div className="data-table">
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cellClass(column)}
                aria-sort={sort && sort.key === column.key ? sort.direction : "none"}
              >
                <button type="button" className="data-table__sort" onClick={() => toggle(column.key)}>
                  {column.label}
                  <LuArrowUp aria-hidden="true" />
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const key = rowKey(row);
            return (
              <tr
                key={key}
                className={rowClass}
                tabIndex={rowTabIndex}
                data-selected={key === selectedKey}
                onClick={onRowSelect ? () => onRowSelect(row) : undefined}
                onKeyDown={onRowSelect ? (event) => onRowKey(event, row) : undefined}
              >
                {columns.map((column) => (
                  <td key={column.key} className={cellClass(column)}>
                    {cellContent(column, row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
