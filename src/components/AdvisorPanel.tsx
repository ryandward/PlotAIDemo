import { createPortal } from "react-dom";
import { useRef, useEffect, useState, useCallback } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AdvisorBlock, PendingToolCall, PlotBlock, RStatBlock } from "../lib/agent";
import { ClaudeHeatmap } from "./ClaudeHeatmap";

interface AdvisorPanelProps {
  blocks: AdvisorBlock[];
  pending: PendingToolCall | null;
  processing: boolean;
  needsKey: "setup" | "error" | null;
  keyError: string | null;
  apiKeyMasked: string | null;
  serverHasKey: boolean;
  approveTool: () => void;
  feedbackPlot: (vote: "up" | "down") => void;
  plotAction: (toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => void;
  reRenderPlot: (toolUseId: string, width: number, height: number) => Promise<void>;
  send: (text: string) => void;
  setApiKey: (key: string) => void;
  clearApiKey: () => void;
  testPlot: (sql: string, code: string) => Promise<void>;
}

function ExportMenu({ block }: { block: PlotBlock }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const isHttpgd = block.imageUrl?.startsWith("/api/httpgd/");

  return (
    <div className="plot-popout__export" ref={ref}>
      <button
        className="plot-popout__action"
        title="Save as..."
        onClick={(e) => { e.stopPropagation(); setOpen(!open); }}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 2v8M5 7l3 3 3-3" /><path d="M3 11v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" />
        </svg>
      </button>
      {open && (
        <div className="plot-popout__export-menu">
          <button onClick={() => { setOpen(false); exportPlot(block, "png"); }}>
            PNG <span className="plot-popout__menu-hint">raster</span>
          </button>
          {isHttpgd && (<>
            <button onClick={() => { setOpen(false); exportPlot(block, "svg"); }}>
              SVG <span className="plot-popout__menu-hint">vector</span>
            </button>
            <button onClick={() => { setOpen(false); exportPlot(block, "pdf"); }}>
              PDF <span className="plot-popout__menu-hint">vector</span>
            </button>
          </>)}
        </div>
      )}
    </div>
  );
}

// ── Floating plot viewer (portaled to body, draggable + resizable) ──

const PLOT_MIN_W = 360;
const PLOT_MIN_H = 280;

const FORMAT_EXT: Record<string, string> = { png: "png", svg: "svg", pdf: "pdf" };

function exportPlot(block: PlotBlock, format: "png" | "svg" | "pdf") {
  if (!block.imageUrl) return;
  const slug = block.title.replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase();
  const ext = FORMAT_EXT[format];
  const isHttpgd = block.imageUrl.startsWith("/api/httpgd/");

  if (isHttpgd) {
    // Stream download directly from server — no JS blob buffering.
    // &download=<filename> tells the Express proxy to add Content-Disposition.
    const url = block.imageUrl.replace(/renderer=\w+/, "").replace(/&$/, "")
      + `&renderer=${format}&download=${slug}.${ext}`;
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}.${ext}`;
    a.click();
  } else {
    // PNG fallback (no httpgd) — blob URL is already a PNG
    const a = document.createElement("a");
    a.href = block.imageUrl;
    a.download = `${slug}.png`;
    a.click();
  }
}

function PlotPopout({ block, reRenderPlot, onClose }: {
  block: PlotBlock;
  reRenderPlot: AdvisorPanelProps["reRenderPlot"];
  onClose: () => void;
}) {
  const [pos, setPos] = useState(() => {
    const w = Math.min(720, window.innerWidth);
    const h = Math.min(540, window.innerHeight);
    return {
      x: Math.max(0, (window.innerWidth - w) / 2),
      y: Math.max(0, (window.innerHeight - h) / 2),
      w, h,
    };
  });
  const [stale, setStale] = useState(false);
  const [readyUrl, setReadyUrl] = useState(block.imageUrl);
  const [maximized, setMaximized] = useState(false);
  const restoreRef = useRef({ x: 0, y: 0, w: 720, h: 540 });
  const renderedSizeRef = useRef({ w: 600, h: 450 });
  const debounceRef = useRef(0);

  // When block.imageUrl changes, preload offscreen then swap
  useEffect(() => {
    if (!block.imageUrl || block.imageUrl === readyUrl) return;
    setStale(true);
    const img = new Image();
    img.onload = () => { setReadyUrl(block.imageUrl!); setStale(false); };
    img.onerror = () => { setReadyUrl(block.imageUrl!); setStale(false); };
    img.src = block.imageUrl;
  }, [block.imageUrl, readyUrl]);

  const toggleMaximize = useCallback(() => {
    if (maximized) {
      setPos(restoreRef.current);
      setMaximized(false);
    } else {
      restoreRef.current = pos;
      setPos({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight });
      setMaximized(true);
    }
  }, [maximized, pos]);

  // Drag the title bar to move — clamped so titlebar is always reachable
  const onDragStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX - pos.x;
    const startY = e.clientY - pos.y;
    const onMove = (ev: PointerEvent) =>
      setPos((p) => ({
        ...p,
        x: Math.max(0, Math.min(window.innerWidth - p.w, ev.clientX - startX)),
        y: Math.max(0, Math.min(window.innerHeight - p.h, ev.clientY - startY)),
      }));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [pos.x, pos.y]);

  // Drag the corner handle to resize
  const onResizeStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = pos.w;
    const startH = pos.h;
    const onMove = (ev: PointerEvent) =>
      setPos((p) => ({
        ...p,
        w: Math.min(window.innerWidth - p.x, Math.max(PLOT_MIN_W, startW + ev.clientX - startX)),
        h: Math.min(window.innerHeight - p.y, Math.max(PLOT_MIN_H, startH + ev.clientY - startY)),
      }));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [pos.w, pos.h]);

  // Re-render when size stabilizes (httpgd: instant URL swap; PNG: re-execute)
  useEffect(() => {
    if (!block.code) return;
    const cw = Math.round(pos.w - 24);
    const ch = Math.round(pos.h - 56);
    if (cw < PLOT_MIN_W || ch < PLOT_MIN_H) return;
    if (Math.abs(cw - renderedSizeRef.current.w) < 20 && Math.abs(ch - renderedSizeRef.current.h) < 20) return;

    setStale(true);
    clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(async () => {
      renderedSizeRef.current = { w: cw, h: ch };
      await reRenderPlot(block.toolUseId, cw, ch);
      // stale clears when the preloader finishes in the imageUrl effect
    }, 400);

    return () => clearTimeout(debounceRef.current);
  }, [pos.w, pos.h, block.toolUseId, block.data, block.code, reRenderPlot]);

  return createPortal(
    <div
      className="plot-popout"
      data-maximized={maximized || undefined}
      style={{ left: pos.x, top: pos.y, width: pos.w, height: pos.h }}
    >
      <div className="plot-popout__titlebar" onPointerDown={onDragStart}>
        <div className="plot-popout__dots">
          <button
            className="plot-popout__dot plot-popout__dot--close"
            title="Close"
            onClick={onClose}
          />
          <button
            className="plot-popout__dot plot-popout__dot--maximize"
            title={maximized ? "Restore" : "Maximize"}
            onClick={toggleMaximize}
          />
        </div>
        <span className="plot-popout__title">{block.title}</span>
        <ExportMenu block={block} />
      </div>
      <div className="plot-popout__body">
        <img
          src={readyUrl}
          alt={block.title}
          className={stale ? "plot-popout__img--stale" : undefined}
        />
      </div>
      <div className="plot-popout__grip" onPointerDown={onResizeStart} />
    </div>,
    document.body,
  );
}

/** Inline trigger — opens the plot in the floating viewer. */
function PlotImage({ block, reRenderPlot }: { block: PlotBlock; reRenderPlot: AdvisorPanelProps["reRenderPlot"] }) {
  const [popped, setPopped] = useState(false);

  return (
    <>
      <button
        className="button plot-popout__open-btn"
        onClick={() => setPopped(true)}
      >
        View Plot
      </button>
      {popped && (
        <PlotPopout block={block} reRenderPlot={reRenderPlot} onClose={() => setPopped(false)} />
      )}
    </>
  );
}

function renderToolBlock(
  block: AdvisorBlock & { kind: "sql" | "heatmap" },
  pending: PendingToolCall | null,
  processing: boolean,
  approveTool: () => void,
) {
  return (
    <>
      <div className="advisor__sql-reasoning">{block.reasoning}</div>
      <details className="advisor__sql-details">
        <summary className="advisor__sql-summary">{block.kind === "heatmap" ? "SQL VIZ" : "SQL"}</summary>
        <div className="advisor__sql-code">{block.sql}</div>
      </details>
      {pending?.toolUseId === block.toolUseId && (
        <div className="advisor__sql-footer">
          <button
            className="button advisor__run-btn"
            disabled={processing}
            onClick={() => approveTool()}
          >
            {block.kind === "heatmap" ? "Render Heatmap" : "Approve Query"}
          </button>
        </div>
      )}
      {block.status === "running" && (
        <div className="advisor__sql-footer">
          <span className="advisor__sql-badge" data-state="running">Running...</span>
        </div>
      )}
      {block.status === "done" && block.kind === "sql" && (
        <div className="advisor__sql-footer">
          <span className="advisor__sql-badge" data-state="done">Complete</span>
        </div>
      )}
      {block.status === "error" && (
        <div className="advisor__sql-footer">
          <span className="advisor__sql-badge" data-state="error">Error</span>
        </div>
      )}
      {block.kind === "sql" && block.status === "done" && block.result && (
        <details className="advisor__sql-details">
          <summary className="advisor__sql-summary">View Results</summary>
          <div className="advisor__sql-result">{block.result}</div>
        </details>
      )}
      {block.kind === "heatmap" && block.status === "done" && block.data && (
        <>
          <ClaudeHeatmap block={block} />
          <details className="advisor__sql-details">
            <summary className="advisor__sql-summary">Figure legend</summary>
            <div className="advisor__sql-result">{block.reasoning}</div>
          </details>
        </>
      )}
      {block.status === "error" && block.error && (
        <div className="advisor__sql-error">{block.error}</div>
      )}
    </>
  );
}

export function AdvisorPanel({ blocks, pending, processing, needsKey, keyError, apiKeyMasked, serverHasKey, approveTool, feedbackPlot, plotAction, reRenderPlot, send, setApiKey, clearApiKey, testPlot }: AdvisorPanelProps) {
  const advisorRef = useRef<HTMLDivElement>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [chatDraft, setChatDraft] = useState("");
  const [showKeyForm, setShowKeyForm] = useState(false);

  const runTestPlot = useCallback(() => {
    testPlot(
      "SELECT tissue_code, fpkm FROM expression_long WHERE gene_id = (SELECT gene_id FROM expression_wide ORDER BY GREATEST(CL,CR,CO,KI,LI,LU,MG,OV,PA,SP,ST) DESC LIMIT 1) ORDER BY tissue_code",
      `ggplot(df, aes(x = reorder(tissue_code, -fpkm), y = fpkm, fill = tissue_code)) +
  geom_col(show.legend = FALSE) +
  scale_fill_viridis_d() +
  theme_minimal(base_size = 14) +
  labs(title = "Test Plot: Top Gene Expression by Tissue",
       subtitle = "R worker pipeline test",
       x = "Tissue", y = "FPKM") +
  theme(axis.text.x = element_text(angle = 45, hjust = 1))`,
    );
  }, [testPlot]);

  // Keep scrolled to bottom
  useEffect(() => {
    const el = advisorRef.current;
    if (!el) return;
    const observer = new MutationObserver(() => {
      el.scrollTop = el.scrollHeight;
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, []);

  return (
    <div className="advisor" ref={advisorRef}>
      <div className="advisor__header">
        <span>Advisor</span>
        <span className="advisor__key-badge">
          {apiKeyMasked ? (
            <code className="advisor__key-masked">{apiKeyMasked}</code>
          ) : serverHasKey ? (
            <code className="advisor__key-masked">hosted key</code>
          ) : null}
          {keyError && <span className="advisor__key-error" title={keyError}>error</span>}
          <button className="advisor__key-action" onClick={() => setShowKeyForm((v) => !v)}>
            {apiKeyMasked || serverHasKey ? "Change" : "Set key"}
          </button>
          {(apiKeyMasked || serverHasKey) && (
            <button
              className="advisor__key-action advisor__key-action--revoke"
              onClick={() => { clearApiKey(); setShowKeyForm(false); }}
            >
              Revoke
            </button>
          )}
        </span>
      </div>
      <div className="stack advisor__log">
        {blocks.map((block, i) =>
          block.kind === "user" ? (
            <div key={i} className="advisor__user-message">{block.content}</div>
          ) : block.kind === "error" ? (
            <div key={i} className="advisor__error-block">{block.content}</div>
          ) : block.kind === "text" ? (
            <div key={i} className="advisor__message"><Markdown remarkPlugins={[remarkGfm]}>{block.content}</Markdown></div>
          ) : block.kind === "note" ? (
            <div key={i} className="advisor__note">{block.content}</div>
          ) : block.kind === "plot" ? (
            <div key={i} className="advisor__plot-block">
              <div className="advisor__plot-title">{block.title}</div>
              <details className="advisor__sql-details">
                <summary className="advisor__sql-summary">SQL</summary>
                <div className="advisor__sql-code">{block.sql}</div>
              </details>
              {block.code && (
                <details className="advisor__sql-details">
                  <summary className="advisor__sql-summary">R (illustrator)</summary>
                  <pre className="advisor__plot-code">{block.code}</pre>
                </details>
              )}
              {block.status === "pending" && pending?.toolUseId === block.toolUseId && (
                <div className="advisor__plot-feedback">
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="up"
                    onClick={() => feedbackPlot("up")}
                  >
                    Illustrate
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="down"
                    onClick={() => feedbackPlot("down")}
                  >
                    Skip
                  </button>
                </div>
              )}
              {block.status === "rendering" && (
                <div className="advisor__sql-footer">
                  <span className="advisor__sql-badge" data-state="running">Rendering plot...</span>
                </div>
              )}
              {block.imageUrl && (
                <PlotImage block={block} reRenderPlot={reRenderPlot} />
              )}
              {block.status === "done" && block.imageUrl && block.feedback === "up" && (
                <div className="advisor__plot-feedback">
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="up"
                    onClick={() => plotAction(block.toolUseId, "keep_going")}
                  >
                    Keep going
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    onClick={() => plotAction(block.toolUseId, "retry")}
                  >
                    Try again
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    onClick={() => plotAction(block.toolUseId, "different")}
                  >
                    Different angle
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="down"
                    onClick={() => plotAction(block.toolUseId, "reject")}
                  >
                    Reject
                  </button>
                </div>
              )}
              {block.status === "error" && block.error && (
                <div className="advisor__sql-error">{block.error}</div>
              )}
              {block.status === "error" && (
                <div className="advisor__plot-feedback">
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    onClick={() => plotAction(block.toolUseId, "retry")}
                  >
                    Try again
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    onClick={() => plotAction(block.toolUseId, "different")}
                  >
                    Different angle
                  </button>
                </div>
              )}
              {block.feedback === "down" && (
                <div className="advisor__plot-verdict" data-vote="down">
                  Rejected
                </div>
              )}
            </div>
          ) : block.kind === "rstat" ? (
            <div key={i} className="advisor__sql-block" data-status={block.status}>
              <div className="advisor__sql-reasoning">{block.reasoning}</div>
              <details className="advisor__sql-details">
                <summary className="advisor__sql-summary">SQL</summary>
                <div className="advisor__sql-code">{block.sql}</div>
              </details>
              <details className="advisor__sql-details">
                <summary className="advisor__sql-summary">R code</summary>
                <pre className="advisor__plot-code">{block.code}</pre>
              </details>
              {pending?.toolUseId === block.toolUseId && (
                <div className="advisor__sql-footer">
                  <button
                    className="button advisor__run-btn"
                    disabled={processing}
                    onClick={() => approveTool()}
                  >
                    Run R
                  </button>
                </div>
              )}
              {block.status === "running" && (
                <div className="advisor__sql-footer">
                  <span className="advisor__sql-badge" data-state="running">Running R...</span>
                </div>
              )}
              {block.status === "done" && (
                <div className="advisor__sql-footer">
                  <span className="advisor__sql-badge" data-state="done">Complete</span>
                </div>
              )}
              {block.status === "done" && block.result && (
                <details className="advisor__sql-details" open>
                  <summary className="advisor__sql-summary">R output</summary>
                  <pre className="advisor__sql-result">{block.result}</pre>
                </details>
              )}
              {block.status === "error" && block.error && (
                <div className="advisor__sql-error">{block.error}</div>
              )}
            </div>
          ) : (
            <div key={i} className="advisor__sql-block" data-status={block.status}>
              {renderToolBlock(block, pending, processing, approveTool)}
            </div>
          ),
        )}
        {processing && !pending && (
          <div className="advisor__thinking">
            <span className="advisor__thinking-dot" />
            <span className="advisor__thinking-dot" />
            <span className="advisor__thinking-dot" />
            <span className="advisor__thinking-label">Analyzing</span>
          </div>
        )}
        {blocks.length === 0 && !processing && (
          <div className="advisor__placeholder">
            <p>Adjust the parameters to begin exploration.</p>
            <button
              className="button advisor__test-plot-btn"
              onClick={runTestPlot}
            >
              Render Test Plot
            </button>
          </div>
        )}
      </div>
      <div className="advisor__chat-bar">
        {needsKey ? (
          <div className="advisor__key-prompt" data-variant={needsKey === "error" ? "error" : "setup"}>
            {needsKey === "error" && keyError && (
              <p className="text-caption advisor__key-error-msg">{keyError}</p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (keyDraft.trim()) {
                  setApiKey(keyDraft.trim());
                  setKeyDraft("");
                }
              }}
              className="advisor__key-form"
            >
              <input
                type="password"
                className="advisor__key-input"
                placeholder="Anthropic API key (sk-ant-...)"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                autoFocus
              />
              <button type="submit" className="button advisor__run-btn" disabled={!keyDraft.trim()}>
                Go
              </button>
              {needsKey === "error" && serverHasKey && (
                <button type="button" className="button button--secondary" onClick={() => clearApiKey()}>
                  Use hosted key
                </button>
              )}
            </form>
          </div>
        ) : (<>
          {showKeyForm && (
            <div className="advisor__key-prompt" data-variant="setup">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (keyDraft.trim()) {
                    setApiKey(keyDraft.trim());
                    setKeyDraft("");
                    setShowKeyForm(false);
                  }
                }}
                className="advisor__key-form"
              >
                <input
                  type="password"
                  className="advisor__key-input"
                  placeholder="sk-ant-..."
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  autoFocus
                />
                <button type="submit" className="button advisor__run-btn" disabled={!keyDraft.trim()}>
                  Use Key
                </button>
                <button type="button" className="button button--secondary" onClick={() => { setShowKeyForm(false); setKeyDraft(""); }}>
                  Cancel
                </button>
              </form>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (chatDraft.trim()) {
                send(chatDraft.trim());
                setChatDraft("");
              }
            }}
            className="advisor__chat-form"
          >
            <input
              type="text"
              className="advisor__chat-input"
              placeholder="Ask the biologist..."
              value={chatDraft}
              onChange={(e) => setChatDraft(e.target.value)}
            />
            <button type="submit" className="button advisor__chat-send" disabled={!chatDraft.trim()}>
              Send
            </button>
          </form>
        </>)}
        {blocks.length > 0 && (
          <div className="advisor__quick-actions">
            <button
              className="button button--secondary advisor__quick-btn"
              onClick={() => send("Wrap it up. Summarize your key findings and conclusions from this exploration session. What did you discover, what's most interesting, and what would you investigate next?")}
            >
              Wrap it up
            </button>
            <button
              className="button button--secondary advisor__quick-btn"
              onClick={() => {
                const lines = blocks.map((b) => {
                  if (b.kind === "text") return b.content;
                  if (b.kind === "error") return `[ERROR] ${b.content}`;
                  if (b.kind === "note") return `[NOTE] ${b.content}`;
                  if (b.kind === "heatmap") {
                    let out = `[HEATMAP] ${b.title}\nReasoning: ${b.reasoning}\n\n-- SQL\n${b.sql}`;
                    if (b.data && b.columns) {
                      const header = ["label", ...b.columns].join("\t");
                      const rows = b.data.map((r) =>
                        [r.label, ...b.columns!.map((c) => r.values[c])].join("\t"),
                      );
                      out += `\n\n-- Data (TSV)\n${header}\n${rows.join("\n")}`;
                    }
                    return out;
                  }
                  if (b.kind === "rstat") return `[R STATS] ${b.reasoning}\n\n-- SQL\n${b.sql}\n\n-- R code\n${b.code}${b.result ? `\n\n--- Output ---\n${b.result}` : ""}${b.error ? `\n--- Error ---\n${b.error}` : ""}`;
                  if (b.kind === "plot") return `[FIGURE] ${b.title}\n\n-- SQL\n${b.sql}${b.code ? `\n\n-- R (illustrator)\n${b.code}` : ""}`;
                  if (b.kind === "user") return `[YOU] ${b.content}`;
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
              Export
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
