import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { StableCounter } from "stablekit.ts";
import { useScrollSnap } from "../lib/useScrollSnap";

// ── Control spec (mirrors Heatmap canopy pattern) ──

interface RangeControl {
  type: "range";
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  reserve: string;
  onChange: (value: number) => void;
}

interface SelectControl {
  type: "select";
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
}

interface MetricControl {
  type: "metric";
  label: string;
  value: string;
  reserve: string;
}

export type ProfilerControl = RangeControl | SelectControl | MetricControl;

// ── Column definition ──

export interface ProfilerColumn {
  key: string;
  label: string;
}

// ── Track definition ──

export interface ProfilerTrack {
  key: string;
  label: ReactNode;
  height: number;
  content: ReactNode;
}

// ── Panel definition ──

export interface ProfilerPanel {
  tab: string;
  label: string;
  tracks: ProfilerTrack[];
  columns: ProfilerColumn[];
  columnLabelHeight: number;
  caption?: ReactNode;
  /** Called when this panel's tab becomes active. */
  onBecomeActive?: () => void;
}

// ── Legend item ──

export interface ProfilerLegendItem {
  color: string;
  id: string;
  label: string;
}

// ── Props ──

export interface HistoneProfilerProps {
  header?: ReactNode;
  panels: ProfilerPanel[];
  dataColumnWidth: number;
  longestRowLabel: string;
  controls: ProfilerControl[];
  legend?: ProfilerLegendItem[];
  hint?: string;
}

// ── Component ──

export function HistoneProfiler({
  header,
  panels,
  dataColumnWidth,
  longestRowLabel,
  controls,
  legend,
  hint,
}: HistoneProfilerProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const tabGroupRef = useRef<HTMLDivElement>(null);
  const [frameScale, setFrameScale] = useState(1);
  const [activeTab, setActiveTab] = useState(panels[0]?.tab ?? "");

  const [snapTrigger, setSnapTrigger] = useState(0);
  const requestSnap = useCallback(() => setSnapTrigger((n) => n + 1), []);
  useScrollSnap(tabGroupRef, activeTab + "|" + snapTrigger);

  const activePanel = panels.find((p) => p.tab === activeTab) ?? panels[0];

  // Replay spring animation when tab switches
  const prevTabRef = useRef(activeTab);
  useEffect(() => {
    if (prevTabRef.current !== activeTab) {
      prevTabRef.current = activeTab;
      activePanel?.onBecomeActive?.();
    }
  }, [activeTab, activePanel]);

  // Shrink frame to fit available width.
  // scrollWidth is unaffected by CSS zoom (returns intrinsic width).
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const parent = frame.parentElement;
    if (!parent) return;

    const ro = new ResizeObserver(() => {
      const available = parent.clientWidth;
      const intrinsic = frame.scrollWidth;
      setFrameScale(intrinsic > available ? available / intrinsic : 1);
    });
    ro.observe(parent);
    return () => ro.disconnect();
  }, []);

  const tickStep = activePanel
    ? dataColumnWidth / activePanel.columns.length
    : 0;

  return (
    <div
      ref={frameRef}
      className="canvas-frame viz-frame"
      style={{
        zoom: frameScale < 1 ? frameScale : undefined,
        "--frame-zoom": frameScale < 1 ? frameScale : undefined,
      } as React.CSSProperties}
    >
      {header && <div className="canvas-frame__header">{header}</div>}
      {header && <hr />}

      {/* TODO: sidebar-width should be measured to match heatmap canopy exactly */}
      <div className="sidebar">
        {/* ── Left column: tab-grid ── */}
        <div
          ref={tabGroupRef}
          className="tab-grid tab-group"
          data-active-tab={activeTab}
          style={{ "--tab-grid-data-col": `calc(${dataColumnWidth}px + var(--space-element) * 2)` } as React.CSSProperties}
        >
          {/* Sticky header: tabs + column labels */}
          <div className="tab-grid__header tab-group__sticky-header">
            <div className="cluster tab-group__bar" role="tablist" style={{ gridColumn: "1 / -1", "--cluster-gap": "0px" } as React.CSSProperties}>
              {panels.map((panel) => (
                <button
                  key={panel.tab}
                  className="tab-group__tab"
                  role="tab"
                  aria-selected={activeTab === panel.tab}
                  onClick={() => setActiveTab(panel.tab)}
                >
                  {panel.label}
                </button>
              ))}
            </div>
            {/* Reserve: sizes auto column for longest label */}
            <StableCounter
              value=""
              reserve={longestRowLabel}
              style={{
                height: 0,
                overflow: "hidden",
                paddingRight: "var(--space-element)",
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                fontWeight: "var(--weight-semibold)",
              }}
            />
            {/* Column labels — rotated, same as Heatmap */}
            {activePanel && (
              <div
                style={{
                  display: "flex",
                  height: activePanel.columnLabelHeight,
                  alignItems: "flex-end",
                  overflow: "visible",
                }}
              >
                {activePanel.columns.map((col) => (
                  <div
                    key={col.key}
                    style={{
                      width: tickStep,
                      position: "relative",
                      height: "100%",
                      "--col-center": `${tickStep / 2}px`,
                    } as React.CSSProperties}
                  >
                    <span className="axis-label axis-label--col">
                      {col.label}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Panel tracks */}
          {panels.map((panel) => (
            <ProfilerPanelView
              key={panel.tab}
              panel={panel}
              visible={panel.tab === activeTab}
            />
          ))}
        </div>

        {/* ── Right column: canopy ── */}
        <div className="sticky-panel canopy">
          {controls.map((ctrl) => (
            <CanopyControl key={ctrl.label} control={ctrl} onCommit={requestSnap} />
          ))}

          {/* Legend in canopy */}
          {legend && legend.length > 0 && (
            <div className="canopy__section">
              <div className="canopy__label">Legend</div>
              <div className="stack" style={{ "--stack-gap": "var(--space-element)" } as React.CSSProperties}>
                {legend.map((item) => (
                  <div key={item.id} className="cluster" style={{ "--cluster-gap": "var(--space-element)" } as React.CSSProperties}>
                    <span className="legend-swatch" style={{ backgroundColor: item.color }} />
                    <span className="text-caption">
                      <strong>{item.id}</strong> {item.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {hint && <p className="text-caption color-muted">{hint}</p>}
        </div>
      </div>
    </div>
  );
}

// ── Panel renderer ──

function ProfilerPanelView({ panel, visible }: { panel: ProfilerPanel; visible: boolean }) {
  if (!visible) return null;

  return (
    <>
      {/* Row labels (col 1) */}
      <div className="tab-grid__labels">
        {panel.tracks.map((track) => (
          <div
            key={track.key}
            className="axis-label axis-label--row"
            style={{ height: track.height }}
          >
            {track.label}
          </div>
        ))}
      </div>
      {/* Track content (col 2) */}
      <div>
        {panel.tracks.map((track) => (
          <div key={track.key} style={{ height: track.height }}>
            {track.content}
          </div>
        ))}
        {panel.caption}
      </div>
    </>
  );
}

// ── Canopy control renderer (mirrors Heatmap) ──

function CanopyControl({ control, onCommit }: { control: ProfilerControl; onCommit: () => void }) {
  if (control.type === "select") {
    return (
      <div className="canopy__section">
        <div className="canopy__label">{control.label}</div>
        <select
          className="canopy__select"
          value={control.value}
          onChange={(e) => { control.onChange(e.target.value); onCommit(); }}
        >
          {control.options.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>
    );
  }

  if (control.type === "range") {
    return (
      <div className="canopy__section">
        <div className="canopy__label">{control.label}</div>
        <div className="control-grid canopy__params">
          <input
            type="range"
            min={control.min}
            max={control.max}
            step={control.step}
            value={control.value}
            onChange={(e) => control.onChange(Number(e.target.value))}
            onPointerUp={onCommit}
          />
          <StableCounter className="canopy__param-value" value={control.display} reserve={control.reserve} />
        </div>
      </div>
    );
  }

  if (control.type === "metric") {
    return (
      <div className="canopy__section">
        <div className="canopy__label">{control.label}</div>
        <StableCounter className="canopy__metric" value={control.value} reserve={control.reserve} />
      </div>
    );
  }

  return null;
}
