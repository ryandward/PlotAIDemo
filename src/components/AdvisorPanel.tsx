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
  needsKey: boolean;
  approveTool: () => void;
  feedbackPlot: (vote: "up" | "down") => void;
  plotAction: (toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => void;
  reRenderPlot: (toolUseId: string, width: number, height: number) => Promise<void>;
  send: (text: string) => void;
  setApiKey: (key: string) => void;
}

// ── Floating plot window (portaled to body, draggable + resizable) ──

const PLOT_MIN_W = 300;
const PLOT_MIN_H = 225;

function PlotPopout({ block, reRenderPlot, onClose }: {
  block: PlotBlock;
  reRenderPlot: AdvisorPanelProps["reRenderPlot"];
  onClose: () => void;
}) {
  const [pos, setPos] = useState(() => ({
    x: Math.max(40, (window.innerWidth - 640) / 2),
    y: Math.max(40, (window.innerHeight - 520) / 2),
    w: 640, h: 480,
  }));
  const [rendering, setRendering] = useState(false);
  const renderedSizeRef = useRef({ w: 600, h: 450 });
  const debounceRef = useRef(0);

  // Drag the title bar to move
  const onDragStart = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX - pos.x;
    const startY = e.clientY - pos.y;
    const onMove = (ev: PointerEvent) =>
      setPos((p) => ({ ...p, x: ev.clientX - startX, y: ev.clientY - startY }));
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
        w: Math.max(PLOT_MIN_W, startW + ev.clientX - startX),
        h: Math.max(PLOT_MIN_H, startH + ev.clientY - startY),
      }));
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, [pos.w, pos.h]);

  // Re-render R plot when size stabilizes
  useEffect(() => {
    if (!block.code) return;
    // Content area = window minus title bar (~32px) and padding
    const cw = Math.round(pos.w - 16);
    const ch = Math.round(pos.h - 48);
    if (cw < PLOT_MIN_W || ch < PLOT_MIN_H) return;
    if (Math.abs(cw - renderedSizeRef.current.w) < 20 && Math.abs(ch - renderedSizeRef.current.h) < 20) return;

    clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(async () => {
      renderedSizeRef.current = { w: cw, h: ch };
      setRendering(true);
      try { await reRenderPlot(block.toolUseId, cw, ch); }
      finally { setRendering(false); }
    }, 400);

    return () => clearTimeout(debounceRef.current);
  }, [pos.w, pos.h, block.toolUseId, block.data, block.code, reRenderPlot]);

  return createPortal(
    <div
      className="plot-popout"
      style={{ left: pos.x, top: pos.y, width: pos.w, height: pos.h }}
    >
      <div className="plot-popout__titlebar" onPointerDown={onDragStart}>
        <span className="plot-popout__title">{block.title}</span>
        <button className="plot-popout__close" onClick={onClose}>&times;</button>
      </div>
      <div className="plot-popout__body">
        <img src={block.imageUrl} alt={block.title} />
        {rendering && <div className="plot-popout__rerender">Re-rendering…</div>}
      </div>
      <div className="plot-popout__grip" onPointerDown={onResizeStart} />
    </div>,
    document.body,
  );
}

/** Inline thumbnail — click to pop out into floating window. */
function PlotImage({ block, reRenderPlot }: { block: PlotBlock; reRenderPlot: AdvisorPanelProps["reRenderPlot"] }) {
  const [popped, setPopped] = useState(false);
  const canResize = !!block.code;

  return (
    <>
      <div
        className="advisor__plot-image"
        data-can-pop={canResize || undefined}
        onClick={() => canResize && setPopped(true)}
      >
        <img src={block.imageUrl} alt={block.title} />
        {canResize && <span className="advisor__plot-expand-hint">Click to expand</span>}
      </div>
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

export function AdvisorPanel({ blocks, pending, processing, needsKey, approveTool, feedbackPlot, plotAction, reRenderPlot, send, setApiKey }: AdvisorPanelProps) {
  const advisorRef = useRef<HTMLDivElement>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [chatDraft, setChatDraft] = useState("");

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
      <div className="advisor__header">Advisor</div>
      {needsKey && (
        <div className="advisor__key-prompt">
          <p className="text-caption">
            The hosted API key is unavailable. Enter your own Anthropic API key to continue. It is only held in memory for this session.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (keyDraft.trim()) {
                setApiKey(keyDraft.trim());
                setKeyDraft("");
              }
            }}
            style={{ display: "flex", gap: "var(--space-element)" }}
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
          </form>
        </div>
      )}
      <div className="stack advisor__log">
        {blocks.map((block, i) =>
          block.kind === "user" ? (
            <div key={i} className="advisor__user-message">{block.content}</div>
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
                    disabled={processing}
                    onClick={() => feedbackPlot("up")}
                  >
                    Illustrate
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="down"
                    disabled={processing}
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
                    disabled={processing}
                    onClick={() => plotAction(block.toolUseId, "keep_going")}
                  >
                    Keep going
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    disabled={processing}
                    onClick={() => plotAction(block.toolUseId, "retry")}
                  >
                    Try again
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    disabled={processing}
                    onClick={() => plotAction(block.toolUseId, "different")}
                  >
                    Different angle
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    data-vote="down"
                    disabled={processing}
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
                    disabled={processing}
                    onClick={() => plotAction(block.toolUseId, "retry")}
                  >
                    Try again
                  </button>
                  <button
                    className="button button--secondary advisor__feedback-btn"
                    disabled={processing}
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
          <p className="advisor__placeholder">
            Adjust the parameters to begin exploration.
          </p>
        )}
      </div>
      <div className="advisor__chat-bar">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (chatDraft.trim() && !processing) {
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
            disabled={processing || needsKey}
          />
          <button type="submit" className="button advisor__chat-send" disabled={processing || !chatDraft.trim()}>
            Send
          </button>
        </form>
        {blocks.length > 0 && (
          <div className="advisor__quick-actions">
            <button
              className="button button--secondary advisor__quick-btn"
              disabled={processing}
              onClick={() => send("Wrap it up. Summarize your key findings and conclusions from this exploration session. What did you discover, what's most interesting, and what would you investigate next?")}
            >
              Wrap it up
            </button>
            <button
              className="button button--secondary advisor__quick-btn"
              onClick={() => {
                const lines = blocks.map((b) => {
                  if (b.kind === "text") return b.content;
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
