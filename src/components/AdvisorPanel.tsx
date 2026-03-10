import { useRef, useEffect, useState } from "react";
import type { AdvisorBlock, PendingToolCall } from "../lib/useAnalystAgent";
import { ClaudeHeatmap } from "./ClaudeHeatmap";

interface AdvisorPanelProps {
  blocks: AdvisorBlock[];
  pending: PendingToolCall | null;
  processing: boolean;
  needsKey: boolean;
  approveTool: () => void;
  feedbackPlot: (vote: "up" | "down") => void;
  setApiKey: (key: string) => void;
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
            className="advisor__run-btn"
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

export function AdvisorPanel({ blocks, pending, processing, needsKey, approveTool, feedbackPlot, setApiKey }: AdvisorPanelProps) {
  const advisorRef = useRef<HTMLDivElement>(null);
  const [keyDraft, setKeyDraft] = useState("");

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
            <button type="submit" className="advisor__run-btn" disabled={!keyDraft.trim()}>
              Use Key
            </button>
          </form>
        </div>
      )}
      <div className="stack advisor__log">
        {blocks.map((block, i) =>
          block.kind === "text" ? (
            <div key={i} className="advisor__message">{block.content}</div>
          ) : block.kind === "note" ? (
            <div key={i} className="advisor__note">{block.content}</div>
          ) : block.kind === "plot" ? (
            <div key={i} className="advisor__plot-block">
              <div className="advisor__plot-title">{block.title}</div>
              <details className="advisor__sql-details">
                <summary className="advisor__sql-summary">SQL</summary>
                <div className="advisor__sql-code">{block.sql}</div>
              </details>
              <details className="advisor__sql-details" open>
                <summary className="advisor__sql-summary">R</summary>
                <pre className="advisor__plot-code">{block.code}</pre>
              </details>
              {block.status === "pending" && pending?.toolUseId === block.toolUseId && (
                <div className="advisor__plot-feedback">
                  <button
                    className="advisor__feedback-btn"
                    data-vote="up"
                    disabled={processing}
                    onClick={() => feedbackPlot("up")}
                  >
                    👍 Render
                  </button>
                  <button
                    className="advisor__feedback-btn"
                    data-vote="down"
                    disabled={processing}
                    onClick={() => feedbackPlot("down")}
                  >
                    👎 Skip
                  </button>
                </div>
              )}
              {block.status === "rendering" && (
                <div className="advisor__sql-footer">
                  <span className="advisor__sql-badge" data-state="running">Rendering plot...</span>
                </div>
              )}
              {block.imageUrl && (
                <div className="advisor__plot-image">
                  <img src={block.imageUrl} alt={block.title} />
                </div>
              )}
              {block.status === "error" && block.error && (
                <div className="advisor__sql-error">{block.error}</div>
              )}
              {block.feedback && (
                <div className="advisor__plot-verdict" data-vote={block.feedback}>
                  {block.feedback === "up" ? "👍 Kept" : "👎 Revision needed"}
                </div>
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
      {blocks.length > 0 && (
        <button
          className="advisor__export-btn"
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
              if (b.kind === "plot") return `[FIGURE] ${b.title}\n\n-- SQL\n${b.sql}\n\n-- R\n${b.code}`;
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
  );
}
