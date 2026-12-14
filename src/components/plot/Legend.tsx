import type { SwatchKey } from "./Plot";

export interface LegendEntry extends SwatchKey {
  key: string;
  label: string;
  /** Entries that share a group are set together under its name. */
  group?: string;
}

interface LegendProps {
  /** Names the legend for a screen reader. */
  label: string;
  entries: readonly LegendEntry[];
  /** The isolated entry's key, or null when every series is shown at full strength. */
  isolated: string | null;
  onIsolate: (key: string | null) => void;
}

/**
 * A legend whose entries are toggles.
 *
 * Pressing an entry isolates that series: it keeps its colour and the rest
 * recede. With thirteen chromatin states on screen that turns "which of these
 * near-identical reds is this" into a question the plot answers directly.
 * Pressing it again shows everything.
 */
export function Legend({ label, entries, isolated, onIsolate }: LegendProps) {
  const groups: { name: string; entries: LegendEntry[] }[] = [];
  for (const entry of entries) {
    const name = entry.group ?? "";
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.entries.push(entry);
    else groups.push({ name, entries: [entry] });
  }

  return (
    <div className="legend" role="group" aria-label={label} data-isolating={isolated !== null}>
      {groups.map((group) => (
        <div key={group.name} className="legend__group">
          <span className="legend__label">{group.name}</span>
          {group.entries.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className="legend__item"
              aria-pressed={isolated === entry.key}
              onClick={() => onIsolate(isolated === entry.key ? null : entry.key)}
            >
              <span className="swatch" data-state={entry.state} data-series={entry.series} data-shape={entry.shape} />
              {entry.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

interface StaticLegendProps {
  label: string;
  entries: readonly LegendEntry[];
}

/** A legend that only names the series: for a plot with nothing to isolate. */
export function StaticLegend({ label, entries }: StaticLegendProps) {
  return (
    <ul className="legend" aria-label={label}>
      {entries.map((entry) => (
        <li key={entry.key} className="legend__group">
          <span className="swatch" data-state={entry.state} data-series={entry.series} data-shape={entry.shape} />
          <span>{entry.label}</span>
        </li>
      ))}
    </ul>
  );
}

interface ScaleLegendProps {
  ramp: "seq" | "div";
  low: string;
  high: string;
  /** What the scale measures: "log2(FPKM + 1)". */
  caption: string;
}

/** The key for a colour scale: its two ends and what it measures. */
export function ScaleLegend({ ramp, low, high, caption }: ScaleLegendProps) {
  return (
    <div className="field">
      <span className="field__label">{caption}</span>
      <div className="scale-legend">
        <span>{low}</span>
        <div className="scale-legend__bar" data-ramp={ramp} />
        <span>{high}</span>
      </div>
    </div>
  );
}
