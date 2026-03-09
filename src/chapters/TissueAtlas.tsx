import { useRef, useEffect, useCallback, useState } from "react";
import { SizeRatchet, StableCounter } from "stablekit.ts";
import { TISSUE_CODES, TISSUE_NAMES, STUDY_STATS } from "../data/study";
import { longestValue } from "../data/profile";
import type { TissueCode } from "../data/study";
import { heatmapColor, setupCanvas, tissueColor } from "../lib/canvas";
import { useQuery } from "../lib/useQuery";
import { SpringAnimator } from "../lib/SpringAnimator";
import { ticker } from "../lib/AnimationTicker";
import { useAnalystAgent } from "../lib/useAnalystAgent";

// ── Geometry ──

const COLS = TISSUE_CODES.length;
const CELL = 32;
const GAP = 2;
const CELL_STEP = CELL + GAP;
const CELLS_W = COLS * CELL_STEP;
const TISSUE_LABEL_H = 80;
const MAX_PER_TISSUE = 10;
const MAX_ROWS = MAX_PER_TISSUE * COLS; // 110
const LONGEST_GENE = longestValue("expression_wide", "gene_id");


// ── Data types ──

interface GeneRow {
  gene_id: string;
  symbol: string;
  top_tissue: string;
  max_z: number;
  [key: string]: string | number;
}

interface TooltipData {
  x: number;
  y: number;
  symbol: string;
  tissue: string;
  fpkm: number;
  zscore: number;
  topTissue: string;
  maxZ: number;
}

// ── SQL builder ──

const TC = TISSUE_CODES;
const RAW_COLS = TC.map((t) => `"${t}"`).join(", ");
const LOG_COLS = TC.map((t) => `LOG2("${t}" + 1) AS l_${t}`).join(", ");
const LOG_SUM = TC.map((t) => `l_${t}`).join(" + ");
const VAR_TERMS = (mu: string) =>
  TC.map((t) => `POWER(l_${t} - ${mu}, 2)`).join(" + ");
const Z_COLS = TC.map((t) => `(l_${t} - mu) / NULLIF(sigma, 0) AS z_${t}`).join(",\n    ");
const Z_GREATEST = `GREATEST(${TC.map((t) => `z_${t}`).join(", ")})`;
const TOP_CASE = TC.map((t) => `WHEN z_${t} = max_z THEN '${t}'`).join(" ");

function buildSQL(
  sortTissue: TissueCode | null,
  exprFloor: number,
  specificityMin: number,
  genesPerTissue: number,
): string {
  const baseCTEs = `
    WITH names AS (
      SELECT GeneID, "Gene name" FROM tissue_specific_genes
      UNION
      SELECT GeneID, "Gene name" FROM species_specific_genes
    ),
    base AS (
      SELECT gene_id, ${RAW_COLS}, ${LOG_COLS}
      FROM expression_wide
      WHERE GREATEST(${RAW_COLS}) > ${exprFloor}
    ),
    with_mu AS (
      SELECT *, (${LOG_SUM}) / ${COLS}.0 AS mu
      FROM base
    ),
    with_sigma AS (
      SELECT *, SQRT((${VAR_TERMS("mu")}) / ${COLS - 1}.0) AS sigma
      FROM with_mu
    ),
    zscored AS (
      SELECT *, ${Z_COLS}
      FROM with_sigma
    ),
    with_max AS (
      SELECT *, ${Z_GREATEST} AS max_z
      FROM zscored
    ),
    with_top AS (
      SELECT *, CASE ${TOP_CASE} END AS top_tissue
      FROM with_max
      WHERE max_z >= ${specificityMin}
    )`;

  const selectCols = `
    r.gene_id, COALESCE(n."Gene name", r.gene_id) AS symbol,
    ${TC.map((t) => `r."${t}"`).join(", ")},
    ${TC.map((t) => `r.z_${t}`).join(", ")},
    r.max_z, r.top_tissue`;

  if (sortTissue === null) {
    return `${baseCTEs},
    ranked AS (
      SELECT *, ROW_NUMBER() OVER (
        PARTITION BY top_tissue ORDER BY max_z DESC
      ) AS rn
      FROM with_top
    )
    SELECT ${selectCols}
    FROM ranked r
    LEFT JOIN names n ON r.gene_id = n.GeneID
    WHERE rn <= ${genesPerTissue}
    ORDER BY r.top_tissue, r.max_z DESC`;
  }

  return `${baseCTEs}
    SELECT ${selectCols}
    FROM with_top r
    LEFT JOIN names n ON r.gene_id = n.GeneID
    ORDER BY r.z_${sortTissue} DESC
    LIMIT ${genesPerTissue * COLS}`;
}

// ── Canvas renderer (cells only — no text, no legend) ──

function ExpressionHeatmap() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animatorRef = useRef<SpringAnimator | null>(null);
  const dataRef = useRef<GeneRow[]>([]);
  const activeRowsRef = useRef(0);
  const lastNormalizedRef = useRef<number[]>([]);
  const pulseTickRef = useRef<((now: number) => boolean) | null>(null);
  const highlightColRef = useRef(-1);

  const paint = useCallback((positions: Float64Array) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rows = activeRowsRef.current;
    if (rows === 0) return;
    const h = rows * CELL_STEP;
    const ctx = setupCanvas(canvas, CELLS_W, h);
    ctx.clearRect(0, 0, CELLS_W, h);

    const hl = highlightColRef.current;
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < COLS; j++) {
        ctx.globalAlpha = hl >= 0 && j !== hl ? 0.3 : 1.0;
        const t = positions[i * COLS + j];
        ctx.fillStyle = heatmapColor(t);
        ctx.beginPath();
        ctx.roundRect(j * CELL_STEP, i * CELL_STEP, CELL, CELL, 3);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1.0;
  }, []);

  useEffect(() => {
    animatorRef.current = new SpringAnimator(MAX_ROWS * COLS, paint);
    return () => {
      animatorRef.current?.dispose();
      if (pulseTickRef.current) ticker.unsubscribe(pulseTickRef.current);
    };
  }, [paint]);

  return {
    canvasRef,
    setData(genes: GeneRow[]) {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
        pulseTickRef.current = null;
      }

      dataRef.current = genes;
      activeRowsRef.current = genes.length;
      if (!animatorRef.current) return;

      let maxLog = 0;
      for (const gene of genes) {
        for (const tc of TC) {
          const v = Math.log2((Number(gene[tc]) || 0) + 1);
          if (v > maxLog) maxLog = v;
        }
      }
      if (maxLog === 0) maxLog = 1;

      const normalized: number[] = [];
      for (const gene of genes) {
        for (const tc of TC) {
          normalized.push(Math.log2((Number(gene[tc]) || 0) + 1) / maxLog);
        }
      }
      lastNormalizedRef.current = normalized.slice();
      while (normalized.length < MAX_ROWS * COLS) normalized.push(0);
      animatorRef.current.setNormalized(normalized);
    },
    startPulse(rows: number) {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
      }
      activeRowsRef.current = rows;

      const base = lastNormalizedRef.current;
      const hasBase = base.length > 0;
      const startTime = performance.now();
      const targets: number[] = new Array(MAX_ROWS * COLS).fill(0);

      const tick = (now: number): boolean => {
        if (!animatorRef.current) return false;
        const elapsed = (now - startTime) / 1000;
        for (let i = 0; i < rows; i++) {
          for (let j = 0; j < COLS; j++) {
            const idx = i * COLS + j;
            const phase = i * 0.3 + j * 0.5 + elapsed * 3.0;
            const wave = Math.sin(phase) * 0.5 + 0.5;
            if (hasBase && idx < base.length) {
              targets[idx] = base[idx] * (0.6 + 0.4 * wave);
            } else {
              targets[idx] = 0.05 + 0.10 * wave;
            }
          }
        }
        animatorRef.current.setNormalized(targets);
        return true;
      };

      pulseTickRef.current = tick;
      ticker.subscribe(tick);
    },
    stopPulse() {
      if (pulseTickRef.current) {
        ticker.unsubscribe(pulseTickRef.current);
        pulseTickRef.current = null;
      }
    },
    setHighlightCol(col: number) {
      highlightColRef.current = col;
      if (!pulseTickRef.current && animatorRef.current && lastNormalizedRef.current.length > 0) {
        const cached = lastNormalizedRef.current.slice();
        while (cached.length < MAX_ROWS * COLS) cached.push(0);
        animatorRef.current.setNormalized(cached);
      }
    },
  };
}


// ── Component ──

const transformGenes = (rows: Record<string, unknown>[]) => rows as unknown as GeneRow[];

export function TissueAtlas() {
  const [sortTissue, setSortTissue] = useState<TissueCode | null>(null);
  const [genesPerTissue, setGenesPerTissue] = useState(3);
  const [exprFloorLog, setExprFloorLog] = useState(2.0); // log10 → 100 FPKM
  const [specificityMin, setSpecificityMin] = useState(1.5);
  const [tooltip, setTooltip] = useState<TooltipData | null>(null);
  const lastCellRef = useRef<{ row: number; col: number } | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const advisorScrollRef = useRef<HTMLDivElement>(null);
  const canopyRef = useRef<HTMLDivElement>(null);
  const advisorRef = useRef<HTMLDivElement>(null);

  // Sync advisor height to canopy
  useEffect(() => {
    const canopy = canopyRef.current;
    const advisor = advisorRef.current;
    if (!canopy || !advisor) return;

    const ro = new ResizeObserver(([entry]) => {
      advisor.style.setProperty("--advisor-h", `${entry.contentRect.height}px`);
    });
    ro.observe(canopy);
    return () => ro.disconnect();
  }, []);

  // Nav ejection — push navbar off-screen when canopy sticks
  useEffect(() => {
    const sentinel = sentinelRef.current;
    const nav = document.querySelector(".nav-header") as HTMLElement | null;
    if (!sentinel || !nav) return;

    const navH = nav.getBoundingClientRect().height;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) {
          nav.dataset.state = "ejected";
        } else {
          delete nav.dataset.state;
        }
      },
      { rootMargin: `-${navH}px 0px 0px 0px` },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, []);

  const exprFloor = Math.round(Math.pow(10, exprFloorLog));

  const heatmap = ExpressionHeatmap();

  const sql = buildSQL(sortTissue, exprFloor, specificityMin, genesPerTissue);

  // Debounce SQL so dragging sliders doesn't fire a query every tick
  const [debouncedSql, setDebouncedSql] = useState(sql);
  useEffect(() => {
    const id = setTimeout(() => setDebouncedSql(sql), 100);
    return () => clearTimeout(id);
  }, [sql]);

  const { data: genes, loading: genesLoading } = useQuery<GeneRow[]>(debouncedSql, transformGenes);

  // ── Parameter diff tracking (for Claude narration) ──

  interface ParamSnapshot {
    sortTissue: TissueCode | null;
    exprFloor: number;
    specificityMin: number;
    genesPerTissue: number;
    resultCount: number;
  }

  const prevParamsRef = useRef<ParamSnapshot | null>(null);
  const [queryDiff, setQueryDiff] = useState<string>("");

  const resultCount = genes?.length ?? 0;

  useEffect(() => {
    const prev = prevParamsRef.current;
    const curr: ParamSnapshot = { sortTissue, exprFloor, specificityMin, genesPerTissue, resultCount };
    prevParamsRef.current = curr;

    if (!prev) return;

    const changes: string[] = [];

    if (prev.sortTissue !== curr.sortTissue) {
      const from = prev.sortTissue ? TISSUE_NAMES[prev.sortTissue] : "All Tissues";
      const to = curr.sortTissue ? TISSUE_NAMES[curr.sortTissue] : "All Tissues";
      changes.push(`Target tissue: ${from} → ${to}`);
    }
    if (prev.genesPerTissue !== curr.genesPerTissue) {
      const dir = curr.genesPerTissue > prev.genesPerTissue ? "increased" : "decreased";
      changes.push(`Marker genes per tissue: ${prev.genesPerTissue} → ${curr.genesPerTissue} (${dir})`);
    }
    if (prev.exprFloor !== curr.exprFloor) {
      const dir = curr.exprFloor > prev.exprFloor ? "raised" : "lowered";
      changes.push(`Expression floor: ${prev.exprFloor.toLocaleString()} → ${curr.exprFloor.toLocaleString()} FPKM (${dir})`);
    }
    if (prev.specificityMin !== curr.specificityMin) {
      const dir = curr.specificityMin > prev.specificityMin ? "tightened" : "relaxed";
      changes.push(`Specificity threshold: ${prev.specificityMin.toFixed(1)} → ${curr.specificityMin.toFixed(1)} Z (${dir})`);
    }
    if (prev.resultCount !== curr.resultCount && prev.resultCount > 0) {
      const delta = curr.resultCount - prev.resultCount;
      const sign = delta > 0 ? "+" : "";
      changes.push(`Result set: ${prev.resultCount} → ${curr.resultCount} genes (${sign}${delta})`);
    }

    if (changes.length > 0) setQueryDiff(changes.join("\n"));
  }, [sortTissue, exprFloor, specificityMin, genesPerTissue, resultCount]);

  // ── Claude narrator ──

  const agent = useAnalystAgent();
  const lastNarratedGenesRef = useRef<string>("");
  const hasInteractedRef = useRef(false);

  // Keep advisor chat scrolled to bottom — MutationObserver catches every DOM change
  useEffect(() => {
    const el = advisorRef.current;
    if (!el) return;
    const observer = new MutationObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  // Track deltas silently (no API call), fire to Claude only when results settle
  const pendingDiffRef = useRef<string>("");

  useEffect(() => {
    if (!queryDiff) return;
    hasInteractedRef.current = true;
    pendingDiffRef.current = queryDiff;
  }, [queryDiff]);

  // Fire combined delta + results to Claude when DB settles
  useEffect(() => {
    if (!hasInteractedRef.current) return;
    if (!genes || genes.length === 0 || genesLoading) return;

    const top = genes.slice(0, 8).map((g) => {
      const tissue = TISSUE_NAMES[g.top_tissue as TissueCode] || g.top_tissue;
      const name = g.symbol.startsWith("ENSCAFG") ? `${g.symbol} (uncharacterized)` : g.symbol;
      return `${name} (${tissue}, z=${Number(g.max_z).toFixed(1)})`;
    });
    const results = `${genes.length} genes returned. Top: ${top.join(", ")}`;

    if (results === lastNarratedGenesRef.current) return;
    lastNarratedGenesRef.current = results;

    const diff = pendingDiffRef.current;
    pendingDiffRef.current = "";
    agent.send(diff ? `${diff}\n\n${results}` : results);
  }, [genes, genesLoading]);

  const expectedRows = genesPerTissue * COLS;
  const loading = genesLoading || !genes;

  useEffect(() => { if (genes) heatmap.setData(genes); }, [genes]);

  // Physics-driven loading pulse
  useEffect(() => {
    if (loading) {
      heatmap.startPulse(genes?.length ?? expectedRows);
    } else {
      heatmap.stopPulse();
    }
    return () => { heatmap.stopPulse(); };
  }, [loading, expectedRows]);

  // Highlight active tissue column
  useEffect(() => {
    heatmap.setHighlightCol(sortTissue ? TC.indexOf(sortTissue) : -1);
  }, [sortTissue]);

  const displayRows = genes?.length ?? (loading ? expectedRows : 0);
  const cellsH = displayRows * CELL_STEP;

  // Hit-testing — canvas coordinates start at (0,0), no label offsets
  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!genes || genes.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const col = Math.floor(x / CELL_STEP);
    const row = Math.floor(y / CELL_STEP);

    if (col < 0 || col >= COLS || row < 0 || row >= genes.length) {
      if (lastCellRef.current !== null) {
        lastCellRef.current = null;
        setTooltip(null);
      }
      return;
    }

    const cellX = x - col * CELL_STEP;
    const cellY = y - row * CELL_STEP;
    if (cellX > CELL || cellY > CELL) {
      if (lastCellRef.current !== null) {
        lastCellRef.current = null;
        setTooltip(null);
      }
      return;
    }

    if (lastCellRef.current?.row === row && lastCellRef.current?.col === col) return;
    lastCellRef.current = { row, col };

    const gene = genes[row];
    const tissue = TC[col];
    setTooltip({
      x: (col + 1) * CELL_STEP + 4,
      y: row * CELL_STEP,
      symbol: String(gene.symbol),
      tissue: TISSUE_NAMES[tissue],
      fpkm: Number(gene[tissue]) || 0,
      zscore: Number(gene[`z_${tissue}`]) || 0,
      topTissue: TISSUE_NAMES[gene.top_tissue as TissueCode] || String(gene.top_tissue),
      maxZ: Number(gene.max_z) || 0,
    });
  }

  return (
    <div className="stack" style={{ "--stack-gap": "1.5rem" } as React.CSSProperties}>
      <div>
        <h2>Tissue Transcriptome Atlas</h2>
        <p>
          RNA-seq expression across {STUDY_STATS.tissues} tissues from
          the domestic dog. Genes ranked by log&#x2082; z-score tissue specificity.
        </p>
      </div>

      <div className="grid" style={{ "--grid-min": "10rem" } as React.CSSProperties}>
        <div>
          <div className="stat-value">{STUDY_STATS.genesProfiled.toLocaleString()}</div>
          <div className="stat-label">Genes Quantified</div>
        </div>
        <div>
          <div className="stat-value">{STUDY_STATS.tissues.toLocaleString()}</div>
          <div className="stat-label">Tissues Profiled</div>
        </div>
        <div>
          <div className="stat-value">{genes?.length ?? "..."}</div>
          <div className="stat-label">Genes Shown</div>
        </div>
      </div>

      {/* Sentinel: triggers nav ejection when it scrolls past the navbar */}
      <div ref={sentinelRef} />

      {/* Heatmap + sidebar canopy + advisor */}
      <SizeRatchet axis="width" resetKey={sortTissue} style={{ width: "max-content" }}>
      <div
        className="canvas-frame sidebar"
        style={{ gridTemplateColumns: "auto min-content min-content", overflow: "visible" } as React.CSSProperties}
      >
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `auto ${CELLS_W}px`,
          }}
        >
          {/* Row 1: empty corner + tissue column headers (sticky "7" top bar) */}
          <div
            style={{
              position: "sticky",
              top: 0,
              zIndex: "var(--z-raised)",
              backgroundColor: "var(--color-surface-raised)",
            }}
          />
          <div
            style={{
              display: "flex",
              height: TISSUE_LABEL_H,
              alignItems: "flex-end",
              overflow: "visible",
              position: "sticky",
              top: 0,
              zIndex: "var(--z-raised)",
              backgroundColor: "var(--color-surface-raised)",
            }}
          >
            {TC.map((tc) => {
              const colors = tissueColor(TISSUE_NAMES[tc]);
              return (
                <div
                  key={tc}
                  style={{
                    width: CELL_STEP,
                    position: "relative",
                    height: "100%",
                  }}
                >
                  <span
                    style={{
                      position: "absolute",
                      bottom: 4,
                      left: CELL_STEP / 2,
                      transformOrigin: "0% 100%",
                      transform: "rotate(-60deg)",
                      whiteSpace: "nowrap",
                      fontSize: "var(--text-label)",
                      fontFamily: "var(--font-code)",
                      fontWeight: "var(--weight-medium)",
                      color: colors.text,
                      opacity: sortTissue && sortTissue !== tc ? 0.3 : 1,
                    }}
                  >
                    {TISSUE_NAMES[tc]}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Row 2: gene labels + canvas (always mounted) */}
          <SizeRatchet axis="width" resetKey={sortTissue} style={{ display: "flex", flexDirection: "column" }}>
            {/* Reserve: pre-allocate width for longest expected gene name */}
            <StableCounter
              value=""
              reserve={LONGEST_GENE}
              style={{
                height: 0,
                overflow: "hidden",
                paddingRight: "var(--space-element)",
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                fontWeight: "var(--weight-semibold)",
              }}
            />
            {genes ? genes.map((g) => (
              <div
                key={g.gene_id}
                style={{
                  height: CELL_STEP,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  paddingRight: "var(--space-element)",
                  fontSize: "var(--text-label)",
                  fontFamily: "var(--font-code)",
                  fontWeight: "var(--weight-semibold)",
                  color: "var(--color-text)",
                  whiteSpace: "nowrap",
                }}
              >
                {g.symbol}
              </div>
            )) : (
              <div style={{ height: cellsH }} />
            )}
          </SizeRatchet>

          <div style={{ position: "relative" }}>
            <canvas
              ref={heatmap.canvasRef}
              onMouseMove={handleMouseMove}
              onClick={() => {
                if (!tooltip || !genes) return;
                const row = genes.find((g) => g.symbol === tooltip.symbol);
                if (!row) return;

                // Build full expression profile across all tissues
                const profile = TC.map((tc) => {
                  const fpkm = Number(row[tc]) || 0;
                  return `${TISSUE_NAMES[tc]}: ${fpkm.toLocaleString()} FPKM`;
                }).join(", ");

                const isUncharacterized = tooltip.symbol.startsWith("ENSCAFG");
                agent.send(
                  `USER CLICKED: ${tooltip.symbol}${isUncharacterized ? " (no known gene name — uncharacterized in dogs)" : ""}.\n` +
                  `Expression across all tissues: ${profile}.\n` +
                  `Top tissue: ${tooltip.topTissue} (z=${tooltip.maxZ.toFixed(1)}). ` +
                  `Clicked tissue: ${tooltip.tissue} (${tooltip.fpkm.toLocaleString()} FPKM, z=${tooltip.zscore.toFixed(1)}).\n` +
                  `Explain what this pattern means biologically. Compare to previous clicks if any.`
                );
              }}
              onMouseLeave={() => {
                lastCellRef.current = null;
                setTooltip(null);
              }}
              style={{
                display: "block",
                width: CELLS_W,
                height: cellsH,
                cursor: genes ? "crosshair" : "default",
              }}
            />
            {tooltip && (
              <div
                style={{
                  position: "absolute",
                  left: Math.min(tooltip.x, CELLS_W - 180),
                  top: Math.max(tooltip.y - 8, 0),
                  pointerEvents: "none",
                  background: "var(--color-surface-raised)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "var(--space-element) var(--space-inline)",
                  fontSize: "var(--text-label)",
                  fontFamily: "var(--font-code)",
                  lineHeight: "var(--leading-relaxed)",
                  boxShadow: "var(--shadow-raised)",
                  zIndex: "var(--z-dropdown)",
                  whiteSpace: "nowrap",
                }}
              >
                <div style={{ fontWeight: "var(--weight-semibold)", color: "var(--color-text)" }}>
                  {tooltip.symbol} — {tooltip.tissue}
                </div>
                <div>
                  Absolute Expression:{" "}
                  <strong>{tooltip.fpkm.toLocaleString()}</strong> FPKM
                </div>
                <div>
                  Specificity Z-Score:{" "}
                  <strong>{tooltip.zscore >= 0 ? "+" : ""}{tooltip.zscore.toFixed(2)}</strong>
                </div>
                <div style={{ color: "var(--color-text-muted)" }}>
                  Top: {tooltip.topTissue} (z={tooltip.maxZ >= 0 ? "+" : ""}{tooltip.maxZ.toFixed(2)})
                </div>
              </div>
            )}
          </div>

          {/* Row 3: empty corner + legend (DOM gradient) */}
          <div />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-element)",
              paddingTop: "var(--space-3)",
            }}
          >
            <span
              style={{
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                color: "var(--color-text-muted)",
              }}
            >
              0
            </span>
            <div
              style={{
                width: 200,
                height: 10,
                background:
                  "linear-gradient(to right, hsl(220, 20%, 95%), hsl(228, 47%, 55%), hsl(235, 75%, 30%))",
                borderRadius: "var(--radius-sm)",
              }}
            />
            <span
              style={{
                fontSize: "var(--text-label)",
                fontFamily: "var(--font-code)",
                color: "var(--color-text-muted)",
              }}
            >
              Absolute Expression (log&#x2082; FPKM)
            </span>
          </div>
        </div>

        {/* Sticky canopy (controls) */}
      <div className="canopy" ref={canopyRef}>
        <div className="canopy__section">
          <div className="canopy__label">Target Tissue</div>
          <select
            className="canopy__select"
            value={sortTissue ?? ""}
            onChange={(e) => setSortTissue(e.target.value ? e.target.value as TissueCode : null)}
          >
            <option value="">All Tissues (Balanced)</option>
            {TC.map((tc) => (
              <option key={tc} value={tc}>{TISSUE_NAMES[tc]}</option>
            ))}
          </select>
        </div>

        <div className="canopy__section">
          <div className="canopy__label">Parameters</div>
          <div className="canopy__params">
            <span className="canopy__param-label">Marker Genes</span>
            <input
              type="range" min={1} max={MAX_PER_TISSUE} step={1}
              value={genesPerTissue}
              onChange={(e) => setGenesPerTissue(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={genesPerTissue} reserve={MAX_PER_TISSUE} />

            <span className="canopy__param-label">Base Expression</span>
            <input
              type="range" min={1} max={4} step={0.1}
              value={exprFloorLog}
              onChange={(e) => setExprFloorLog(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={`${exprFloor.toLocaleString()} FPKM`} reserve="10,000 FPKM" />

            <span className="canopy__param-label">Specificity Limit</span>
            <input
              type="range" min={0.5} max={3.0} step={0.1}
              value={specificityMin}
              onChange={(e) => setSpecificityMin(Number(e.target.value))}
            />
            <StableCounter className="canopy__param-value" value={`${specificityMin.toFixed(1)} Z`} reserve="3.0 Z" />
          </div>
        </div>

        <div className="canopy__section">
          <div className="canopy__label">Live Results</div>
          <StableCounter className="canopy__metric" value={`${genes?.length ?? "..."} genes`} reserve={`${MAX_ROWS} genes`} />
        </div>

        <p className="text-caption color-muted">
          Hover any cell for expression details. Click a cell to ask the advisor about it.
        </p>
      </div>

      {/* Sticky advisor chat */}
      <div className="advisor" ref={advisorRef}>
        <div className="advisor__header">Advisor</div>
        <div className="advisor__log" ref={advisorScrollRef}>
          {agent.blocks.map((block, i) =>
            block.kind === "text" ? (
              <div key={i} className="advisor__message">{block.content}</div>
            ) : block.kind === "note" ? (
              <div key={i} className="advisor__note">{block.content}</div>
            ) : (
              <div key={i} className="advisor__sql-block" data-status={block.status}>
                <div className="advisor__sql-reasoning">{block.reasoning}</div>
                <details className="advisor__sql-details">
                  <summary className="advisor__sql-summary">SQL</summary>
                  <div className="advisor__sql-code">{block.sql}</div>
                </details>
                {block.kind === "sql" && agent.pending?.toolUseId === block.toolUseId && (
                  <div className="advisor__sql-footer">
                    <button
                      className="advisor__run-btn"
                      disabled={agent.processing}
                      onClick={() => agent.approveTool()}
                    >
                      Approve Query
                    </button>
                  </div>
                )}
                {block.status === "running" && (
                  <div className="advisor__sql-footer">
                    <span className="advisor__sql-badge" data-state="running">Running...</span>
                  </div>
                )}
                {block.status === "done" && (
                  <div className="advisor__sql-footer">
                    <span className="advisor__sql-badge" data-state="done">Complete</span>
                  </div>
                )}
                {block.status === "error" && (
                  <div className="advisor__sql-footer">
                    <span className="advisor__sql-badge" data-state="error">Error</span>
                  </div>
                )}
                {block.status === "done" && block.result && (
                  <details className="advisor__sql-details">
                    <summary className="advisor__sql-summary">View Results</summary>
                    <div className="advisor__sql-result">{block.result}</div>
                  </details>
                )}
                {block.status === "error" && block.error && (
                  <div className="advisor__sql-error">{block.error}</div>
                )}
              </div>
            ),
          )}
          {agent.processing && !agent.pending && (
            <div className="advisor__thinking">
              <span className="advisor__thinking-dot" />
              <span className="advisor__thinking-dot" />
              <span className="advisor__thinking-dot" />
              <span className="advisor__thinking-label">Analyzing</span>
            </div>
          )}
          {agent.blocks.length === 0 && !agent.processing && (
            <p className="advisor__placeholder">
              Adjust the parameters to begin exploration.
            </p>
          )}
        </div>
        {agent.blocks.length > 0 && (
          <button
            className="advisor__export-btn"
            onClick={() => {
              const lines = agent.blocks.map((b) => {
                if (b.kind === "text") return b.content;
                if (b.kind === "note") return `[NOTE] ${b.content}`;
                return `[SQL] ${b.reasoning}\n${b.sql}${b.result ? `\n--- Result ---\n${b.result}` : ""}${b.error ? `\n--- Error ---\n${b.error}` : ""}`;
              });
              const blob = new Blob([lines.join("\n\n---\n\n")], { type: "text/plain" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = `advisor-transcript-${new Date().toISOString().slice(0, 10)}.txt`;
              a.click();
              URL.revokeObjectURL(a.href);
            }}
          >
            Export Transcript
          </button>
        )}
      </div>
      </div>
      </SizeRatchet>
    </div>
  );
}
