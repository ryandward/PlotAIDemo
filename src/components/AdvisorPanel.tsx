import { useRef, useEffect } from "react";
import type { AdvisorBlock, PendingToolCall } from "../lib/useAnalystAgent";

interface AdvisorPanelProps {
  blocks: AdvisorBlock[];
  pending: PendingToolCall | null;
  processing: boolean;
  approveTool: () => void;
}

export function AdvisorPanel({ blocks, pending, processing, approveTool }: AdvisorPanelProps) {
  const advisorRef = useRef<HTMLDivElement>(null);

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
      <div className="advisor__log">
        {blocks.map((block, i) =>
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
              {block.kind === "sql" && pending?.toolUseId === block.toolUseId && (
                <div className="advisor__sql-footer">
                  <button
                    className="advisor__run-btn"
                    disabled={processing}
                    onClick={() => approveTool()}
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
