import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LuDownload, LuMaximize2, LuMinimize2, LuPanelRightClose, LuX } from "react-icons/lu";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { StateSwap } from "stablekit.ts";
import type { AdvisorBlock, HeatmapBlock, PendingToolCall, PlotBlock, RStatBlock, SqlBlock } from "../lib/agent";
import { READER_SCROLL_WINDOW_MS, SCROLL_UP_KEYS, followAfterScroll } from "../lib/followLog";
import { ClaudeHeatmap } from "./ClaudeHeatmap";
import { Button } from "./ui/controls";

interface AdvisorPanelProps {
  blocks: AdvisorBlock[];
  pending: PendingToolCall | null;
  processing: boolean;
  needsKey: "setup" | "error" | null;
  keyError: string | null;
  model: string;
  modelOptions: readonly string[];
  apiKeyMasked: string | null;
  serverHasKey: boolean;
  approveTool: () => void;
  feedbackPlot: (vote: "up" | "down") => void;
  plotAction: (toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => void;
  reRenderPlot: (toolUseId: string, width: number, height: number) => Promise<void>;
  send: (text: string) => void;
  setApiKey: (key: string) => void;
  setModel: (model: string) => void;
  clearApiKey: () => void;
  testPlot: (sql: string, code: string) => Promise<void>;
  /** Closed, the dock leaves the layout and its width goes to the plots. */
  open: boolean;
  onClose: () => void;
}

// ── Plot export ─────────────────────────────────────────────────────

type ExportFormat = "png" | "svg" | "pdf";

function isHttpgd(url: string | undefined): boolean {
  return url !== undefined && url.startsWith("/api/httpgd/");
}

function exportPlot(block: PlotBlock, format: ExportFormat): void {
  if (!block.imageUrl) return;
  const slug = block.title.replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase();
  const link = document.createElement("a");
  if (isHttpgd(block.imageUrl)) {
    // Streamed straight from the server: &download tells the proxy to add
    // Content-Disposition, so nothing is buffered into a blob here.
    link.href = `${block.imageUrl.replace(/renderer=\w+/, "").replace(/&$/, "")}&renderer=${format}&download=${slug}.${format}`;
    link.download = `${slug}.${format}`;
  } else {
    // Without httpgd the image is already a PNG blob URL.
    link.href = block.imageUrl;
    link.download = `${slug}.png`;
  }
  link.click();
}

function ExportMenu({ block }: { block: PlotBlock }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: globalThis.PointerEvent) => {
      if (ref.current && event.target instanceof Node && !ref.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const pick = (format: ExportFormat) => {
    setOpen(false);
    exportPlot(block, format);
  };

  // Vector formats exist only when R renders through httpgd.
  const formats: { format: ExportFormat; kind: string }[] = isHttpgd(block.imageUrl)
    ? [
        { format: "png", kind: "raster" },
        { format: "svg", kind: "vector" },
        { format: "pdf", kind: "vector" },
      ]
    : [{ format: "png", kind: "raster" }];

  const menu = open ? (
    <div className="plot-popout__menu">
      {formats.map(({ format, kind }) => (
        <button key={format} type="button" className="menu-item" onClick={() => pick(format)}>
          {format.toUpperCase()}
          <span className="menu-item__meta">{kind}</span>
        </button>
      ))}
    </div>
  ) : null;

  return (
    <div className="dropdown-anchor" ref={ref}>
      <Button
        variant="command"
        size="icon"
        aria-label="Save plot as"
        aria-expanded={open}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setOpen(!open)}
      >
        <LuDownload />
      </Button>
      {menu}
    </div>
  );
}

// ── Floating plot viewer: portaled to body, draggable and resizable ──

const PLOT_MIN_W = 360;
const PLOT_MIN_H = 280;

interface PlotPopoutProps {
  block: PlotBlock;
  reRenderPlot: AdvisorPanelProps["reRenderPlot"];
  onClose: () => void;
}

function PlotPopout({ block, reRenderPlot, onClose }: PlotPopoutProps) {
  const [box, setBox] = useState(() => {
    const w = Math.min(720, window.innerWidth);
    const h = Math.min(540, window.innerHeight);
    return { x: Math.max(0, (window.innerWidth - w) / 2), y: Math.max(0, (window.innerHeight - h) / 2), w, h };
  });
  const [stale, setStale] = useState(false);
  const [readyUrl, setReadyUrl] = useState(block.imageUrl);
  const [maximized, setMaximized] = useState(false);
  const restoreRef = useRef(box);
  const renderedRef = useRef({ w: 600, h: 450 });
  const debounceRef = useRef(0);

  // A new image is loaded off-screen first, so the frame never goes blank.
  useEffect(() => {
    const next = block.imageUrl;
    if (!next || next === readyUrl) return;
    setStale(true);
    const image = new Image();
    const swap = () => {
      setReadyUrl(next);
      setStale(false);
    };
    image.onload = swap;
    image.onerror = swap;
    image.src = next;
  }, [block.imageUrl, readyUrl]);

  const toggleMaximize = useCallback(() => {
    if (maximized) {
      setBox(restoreRef.current);
      setMaximized(false);
    } else {
      restoreRef.current = box;
      setBox({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight });
      setMaximized(true);
    }
  }, [maximized, box]);

  /** Runs `onMove` for every pointer move until the pointer is released. */
  const track = (onMove: (event: globalThis.PointerEvent) => void) => {
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Clamped so the title bar can always be reached.
  const onDragStart = (event: PointerEvent) => {
    event.preventDefault();
    const offsetX = event.clientX - box.x;
    const offsetY = event.clientY - box.y;
    track((move) =>
      setBox((current) => ({
        ...current,
        x: Math.max(0, Math.min(window.innerWidth - current.w, move.clientX - offsetX)),
        y: Math.max(0, Math.min(window.innerHeight - current.h, move.clientY - offsetY)),
      })),
    );
  };

  const onResizeStart = (event: PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const startW = box.w;
    const startH = box.h;
    track((move) =>
      setBox((current) => ({
        ...current,
        w: Math.min(window.innerWidth - current.x, Math.max(PLOT_MIN_W, startW + move.clientX - startX)),
        h: Math.min(window.innerHeight - current.y, Math.max(PLOT_MIN_H, startH + move.clientY - startY)),
      })),
    );
  };

  // Re-render once the size settles. With httpgd that is a URL swap; without
  // it R runs again.
  useEffect(() => {
    if (!block.code) return;
    const width = Math.round(box.w - 24);
    const height = Math.round(box.h - 56);
    if (width < PLOT_MIN_W || height < PLOT_MIN_H) return;
    if (Math.abs(width - renderedRef.current.w) < 20 && Math.abs(height - renderedRef.current.h) < 20) return;

    setStale(true);
    window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      renderedRef.current = { w: width, h: height };
      // `stale` clears when the preloader above finishes with the new URL.
      void reRenderPlot(block.toolUseId, width, height);
    }, 400);
    return () => window.clearTimeout(debounceRef.current);
  }, [box.w, box.h, block.toolUseId, block.data, block.code, reRenderPlot]);

  // A maximized viewer fills the screen, so it has no corner to drag.
  const grip = maximized ? null : <div className="plot-popout__grip" onPointerDown={onResizeStart} />;

  return createPortal(
    <div
      className="plot-popout"
      role="dialog"
      aria-label={block.title}
      data-maximized={maximized || undefined}
      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
    >
      <div className="plot-popout__titlebar" onPointerDown={onDragStart}>
        <span className="plot-popout__title">{block.title}</span>
        <ExportMenu block={block} />
        <Button
          variant="command"
          size="icon"
          aria-label={maximized ? "Restore size" : "Maximize"}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={toggleMaximize}
        >
          <StateSwap state={maximized} true={<LuMinimize2 />} false={<LuMaximize2 />} />
        </Button>
        <Button
          variant="command"
          size="icon"
          aria-label="Close plot"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={onClose}
        >
          <LuX />
        </Button>
      </div>
      <div className="plot-popout__body">
        <img src={readyUrl} alt={block.title} data-stale={stale} />
      </div>
      {grip}
    </div>,
    document.body,
  );
}

function PlotImage({ block, reRenderPlot }: { block: PlotBlock; reRenderPlot: AdvisorPanelProps["reRenderPlot"] }) {
  const [open, setOpen] = useState(false);
  const popout = open ? <PlotPopout block={block} reRenderPlot={reRenderPlot} onClose={() => setOpen(false)} /> : null;
  return (
    <div className="tool-card__actions">
      <Button variant="primary" size="sm" onClick={() => setOpen(true)}>View plot</Button>
      {popout}
    </div>
  );
}

// ── Tool cards ──────────────────────────────────────────────────────

function Disclosure({ label, open = false, children }: { label: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open}>
      <summary>{label}</summary>
      <pre className="code-block tool-card__code">{children}</pre>
    </details>
  );
}

function StatusLine({ state, children }: { state: "running" | "done" | "error"; children: ReactNode }) {
  return (
    <div className="tool-card__section">
      <span className="tool-card__status" data-state={state}>{children}</span>
    </div>
  );
}

function ErrorLine({ message }: { message: string | undefined }) {
  if (!message) return null;
  return <div className="tool-card__section color-danger text-mono text-fine">{message}</div>;
}

interface ApprovalProps {
  awaiting: boolean;
  processing: boolean;
  label: string;
  onApprove: () => void;
}

function Approval({ awaiting, processing, label, onApprove }: ApprovalProps) {
  if (!awaiting) return null;
  return (
    <div className="tool-card__actions">
      <Button variant="primary" size="sm" disabled={processing} onClick={onApprove}>{label}</Button>
    </div>
  );
}

function runState(status: "pending" | "running" | "done" | "error", running: string): ReactNode {
  if (status === "running") return <StatusLine state="running">{running}</StatusLine>;
  if (status === "done") return <StatusLine state="done">Complete</StatusLine>;
  if (status === "error") return <StatusLine state="error">Failed</StatusLine>;
  return null;
}

interface ToolProps {
  awaiting: boolean;
  processing: boolean;
  approveTool: () => void;
}

function SqlCard({ block, awaiting, processing, approveTool }: ToolProps & { block: SqlBlock }) {
  const result = block.status === "done" && block.result ? <Disclosure label="Results">{block.result}</Disclosure> : null;
  return (
    <div className="tool-card" data-status={block.status}>
      <div className="tool-card__section">{block.reasoning}</div>
      <Disclosure label="SQL">{block.sql}</Disclosure>
      <Approval awaiting={awaiting} processing={processing} label="Run query" onApprove={approveTool} />
      {runState(block.status, "Running query")}
      {result}
      <ErrorLine message={block.error} />
    </div>
  );
}

function HeatmapCard({ block, awaiting, processing, approveTool }: ToolProps & { block: HeatmapBlock }) {
  const figure = block.status === "done" && block.data ? <ClaudeHeatmap block={block} /> : null;
  const running = block.status === "running" ? <StatusLine state="running">Running query</StatusLine> : null;
  return (
    <div className="tool-card" data-status={block.status}>
      <div className="tool-card__section">{block.reasoning}</div>
      <Disclosure label="SQL">{block.sql}</Disclosure>
      <Approval awaiting={awaiting} processing={processing} label="Render heatmap" onApprove={approveTool} />
      {running}
      {figure}
      <ErrorLine message={block.error} />
    </div>
  );
}

function RStatCard({ block, awaiting, processing, approveTool }: ToolProps & { block: RStatBlock }) {
  const output = block.status === "done" && block.result ? <Disclosure label="R output" open>{block.result}</Disclosure> : null;
  return (
    <div className="tool-card" data-status={block.status}>
      <div className="tool-card__section">{block.reasoning}</div>
      <Disclosure label="SQL">{block.sql}</Disclosure>
      <Disclosure label="R code">{block.code}</Disclosure>
      <Approval awaiting={awaiting} processing={processing} label="Run R" onApprove={approveTool} />
      {runState(block.status, "Running R")}
      {output}
      <ErrorLine message={block.error} />
    </div>
  );
}

interface FigureCardProps {
  block: PlotBlock;
  awaiting: boolean;
  feedbackPlot: AdvisorPanelProps["feedbackPlot"];
  plotAction: AdvisorPanelProps["plotAction"];
  reRenderPlot: AdvisorPanelProps["reRenderPlot"];
}

function FigureCard({ block, awaiting, feedbackPlot, plotAction, reRenderPlot }: FigureCardProps) {
  const act = (action: "retry" | "different" | "reject" | "keep_going") => () => plotAction(block.toolUseId, action);

  const code = block.code ? <Disclosure label="R (illustrator)">{block.code}</Disclosure> : null;
  const vote =
    block.status === "pending" && awaiting ? (
      <div className="tool-card__actions">
        <Button variant="primary" size="sm" onClick={() => feedbackPlot("up")}>Illustrate</Button>
        <Button variant="ghost" size="sm" onClick={() => feedbackPlot("down")}>Skip</Button>
      </div>
    ) : null;
  const rendering = block.status === "rendering" ? <StatusLine state="running">Rendering plot</StatusLine> : null;
  const image = block.imageUrl ? <PlotImage block={block} reRenderPlot={reRenderPlot} /> : null;
  const followUp =
    block.status === "done" && block.imageUrl && block.feedback === "up" ? (
      <div className="tool-card__actions">
        <Button variant="ghost" size="sm" onClick={act("keep_going")}>Keep going</Button>
        <Button variant="ghost" size="sm" onClick={act("retry")}>Try again</Button>
        <Button variant="ghost" size="sm" onClick={act("different")}>Different angle</Button>
        <Button variant="ghost" size="sm" onClick={act("reject")}>Reject</Button>
      </div>
    ) : null;
  const recover =
    block.status === "error" ? (
      <div className="tool-card__actions">
        <Button variant="ghost" size="sm" onClick={act("retry")}>Try again</Button>
        <Button variant="ghost" size="sm" onClick={act("different")}>Different angle</Button>
      </div>
    ) : null;
  const rejected = block.feedback === "down" ? <StatusLine state="done">Rejected</StatusLine> : null;

  return (
    <div className="tool-card" data-status={block.status}>
      <div className="tool-card__section tool-card__title">{block.title}</div>
      <Disclosure label="SQL">{block.sql}</Disclosure>
      {code}
      {vote}
      {rendering}
      {image}
      {followUp}
      <ErrorLine message={block.error} />
      {recover}
      {rejected}
    </div>
  );
}

// ── Transcript export ───────────────────────────────────────────────

function transcriptEntry(block: AdvisorBlock): string {
  const failure = (error: string | undefined) => (error ? `\n--- Error ---\n${error}` : "");
  switch (block.kind) {
    case "text":
      return block.content;
    case "user":
      return `[YOU] ${block.content}`;
    case "error":
      return `[ERROR] ${block.content}`;
    case "note":
      return `[NOTE] ${block.content}`;
    case "sql":
      return `[SQL] ${block.reasoning}\n${block.sql}${block.result ? `\n--- Result ---\n${block.result}` : ""}${failure(block.error)}`;
    case "rstat":
      return `[R STATS] ${block.reasoning}\n\n-- SQL\n${block.sql}\n\n-- R code\n${block.code}${block.result ? `\n\n--- Output ---\n${block.result}` : ""}${failure(block.error)}`;
    case "plot":
      return `[FIGURE] ${block.title}\n\n-- SQL\n${block.sql}${block.code ? `\n\n-- R (illustrator)\n${block.code}` : ""}`;
    case "heatmap": {
      let entry = `[HEATMAP] ${block.title}\nReasoning: ${block.reasoning}\n\n-- SQL\n${block.sql}`;
      if (block.data && block.columns) {
        const columns = block.columns;
        const header = ["label", ...columns].join("\t");
        const rows = block.data.map((row) => [row.label, ...columns.map((column) => row.values[column])].join("\t"));
        entry += `\n\n-- Data (TSV)\n${header}\n${rows.join("\n")}`;
      }
      return entry;
    }
  }
}

function downloadTranscript(blocks: AdvisorBlock[]): void {
  const blob = new Blob([blocks.map(transcriptEntry).join("\n\n---\n\n")], { type: "text/plain" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `advisor-transcript-${new Date().toISOString().slice(0, 10)}.txt`;
  link.click();
  URL.revokeObjectURL(link.href);
}

// ── Panel ───────────────────────────────────────────────────────────

const TEST_PLOT_SQL =
  "SELECT tissue_code, fpkm FROM expression_long WHERE gene_id = (SELECT gene_id FROM expression_wide ORDER BY GREATEST(CL,CR,CO,KI,LI,LU,MG,OV,PA,SP,ST) DESC LIMIT 1) ORDER BY tissue_code";

const TEST_PLOT_R = `ggplot(df, aes(x = reorder(tissue_code, -fpkm), y = fpkm, fill = tissue_code)) +
  geom_col(show.legend = FALSE) +
  scale_fill_viridis_d() +
  theme_minimal(base_size = 14) +
  labs(title = "Test Plot: Top Gene Expression by Tissue",
       subtitle = "R worker pipeline test",
       x = "Tissue", y = "FPKM") +
  theme(axis.text.x = element_text(angle = 45, hjust = 1))`;

const WRAP_UP =
  "Wrap it up. Summarize your key findings and conclusions from this exploration session. What did you discover, what's most interesting, and what would you investigate next?";

export function AdvisorPanel({
  blocks,
  pending,
  processing,
  needsKey,
  model,
  modelOptions,
  apiKeyMasked,
  serverHasKey,
  approveTool,
  feedbackPlot,
  plotAction,
  reRenderPlot,
  send,
  setApiKey,
  setModel,
  clearApiKey,
  testPlot,
  open,
  onClose,
}: AdvisorPanelProps) {
  const logRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [chatDraft, setChatDraft] = useState("");
  const [showKeyForm, setShowKeyForm] = useState(false);

  // The log follows new output only while the reader is at its end. Scrolling
  // up to re-read turns following off, so output that keeps arriving cannot
  // pull the transcript out from under them; scrolling back to the end, or
  // asking something, turns it on again.
  const followingRef = useRef(true);
  const [following, setFollowing] = useState(true);

  const jumpToLatest = useCallback(() => {
    const log = logRef.current;
    if (!log) return;
    followingRef.current = true;
    setFollowing(true);
    log.scrollTop = log.scrollHeight;
  }, []);

  useEffect(() => {
    const log = logRef.current;
    const transcript = transcriptRef.current;
    if (!log || !transcript) return;
    // The reader's own upward input, as distinct from scrolling the browser
    // does when the transcript changes height (see followAfterScroll).
    let readerScrollsUpUntil = 0;
    const readerScrollsUp = () => {
      readerScrollsUpUntil = performance.now() + READER_SCROLL_WINDOW_MS;
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) readerScrollsUp();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_UP_KEYS.has(event.key)) readerScrollsUp();
    };
    // A press on the scrollbar targets the scroller itself. A press on
    // anything in the transcript, such as an approval button, does not scroll.
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.target === log) readerScrollsUp();
    };

    let lastTop = log.scrollTop;
    const onScroll = () => {
      const top = log.scrollTop;
      const next = followAfterScroll(
        followingRef.current,
        lastTop,
        { top, height: log.scrollHeight, viewport: log.clientHeight },
        performance.now() < readerScrollsUpUntil,
      );
      lastTop = top;
      if (next === followingRef.current) return;
      followingRef.current = next;
      setFollowing(next);
    };
    // Sized by its content, so this fires when a block is added, when text
    // streams into one, and when a figure finishes loading. The log itself is
    // watched too: a taller composer shortens it.
    const observer = new ResizeObserver(() => {
      if (followingRef.current) log.scrollTop = log.scrollHeight;
    });
    observer.observe(transcript);
    observer.observe(log);
    log.addEventListener("scroll", onScroll, { passive: true });
    log.addEventListener("wheel", onWheel, { passive: true });
    log.addEventListener("touchmove", readerScrollsUp, { passive: true });
    log.addEventListener("keydown", onKeyDown);
    log.addEventListener("pointerdown", onPointerDown);
    return () => {
      observer.disconnect();
      log.removeEventListener("scroll", onScroll);
      log.removeEventListener("wheel", onWheel);
      log.removeEventListener("touchmove", readerScrollsUp);
      log.removeEventListener("keydown", onKeyDown);
      log.removeEventListener("pointerdown", onPointerDown);
    };
  }, []);

  // A question the reader just asked, from the box or by clicking a plot,
  // belongs in view wherever they had scrolled to.
  const questions = blocks.reduce((count, block) => (block.kind === "user" ? count + 1 : count), 0);
  useEffect(() => {
    if (questions > 0) jumpToLatest();
  }, [questions, jumpToLatest]);

  const hasKey = apiKeyMasked !== null || serverHasKey;
  const keyMode = needsKey !== null || showKeyForm;
  const keyValid = keyDraft.trim().startsWith("sk-ant-") && keyDraft.trim().length > 20;
  const canCancelKey = keyMode && (needsKey === null || (needsKey === "error" && serverHasKey));

  function submit(event: FormEvent): void {
    event.preventDefault();
    if (keyMode) {
      if (!keyValid) return;
      setApiKey(keyDraft.trim());
      setKeyDraft("");
      setShowKeyForm(false);
    } else if (chatDraft.trim()) {
      send(chatDraft.trim());
      setChatDraft("");
    }
  }

  function cancelKey(): void {
    setShowKeyForm(false);
    setKeyDraft("");
    if (needsKey === "error") clearApiKey();
  }

  function renderBlock(block: AdvisorBlock, index: number): ReactNode {
    const awaiting = "toolUseId" in block && pending?.toolUseId === block.toolUseId;
    const tool = { awaiting, processing, approveTool };
    switch (block.kind) {
      case "user":
        return <div key={index} className="bubble bubble-self">{block.content}</div>;
      case "text":
        return (
          <div key={index} className="prose">
            <Markdown remarkPlugins={[remarkGfm]}>{block.content}</Markdown>
          </div>
        );
      case "error":
        return <div key={index} className="note" data-tone="error">{block.content}</div>;
      case "note":
        return <div key={index} className="note">{block.content}</div>;
      case "sql":
        return <SqlCard key={index} block={block} {...tool} />;
      case "heatmap":
        return <HeatmapCard key={index} block={block} {...tool} />;
      case "rstat":
        return <RStatCard key={index} block={block} {...tool} />;
      case "plot":
        return (
          <FigureCard
            key={index}
            block={block}
            awaiting={awaiting}
            feedbackPlot={feedbackPlot}
            plotAction={plotAction}
            reRenderPlot={reRenderPlot}
          />
        );
    }
  }

  const keyLabel = apiKeyMasked ?? (serverHasKey ? "hosted key" : "no key");
  const keyAction = hasKey ? "Change key" : "Set key";
  const revoke = hasKey ? (
    <Button
      variant="command"
      size="xs"
      onClick={() => {
        clearApiKey();
        setShowKeyForm(false);
      }}
    >
      Revoke
    </Button>
  ) : null;

  const thinking =
    processing && !pending ? (
      <div className="thinking" role="status">
        <span className="thinking__dot" />
        <span className="thinking__dot" />
        <span className="thinking__dot" />
        The advisor is working.
      </div>
    ) : null;

  const empty =
    blocks.length === 0 && !processing ? (
      <div className="advisor__empty">
        <p>
          The advisor is a Claude model that can query this dataset and draw figures from it. Click a value in a plot to
          send it a question about that value, or type a question below. It shows you each query and waits for your
          approval before running it.
        </p>
        <Button variant="ghost" size="sm" onClick={() => void testPlot(TEST_PLOT_SQL, TEST_PLOT_R)}>Render a test plot</Button>
      </div>
    ) : null;

  const cancel = canCancelKey ? (
    <Button variant="ghost" onClick={cancelKey}>
      <StateSwap state={needsKey === "error"} true="Use hosted key" false="Cancel" />
    </Button>
  ) : null;

  const quickActions =
    blocks.length > 0 ? (
      <div className="cluster">
        <Button variant="command" size="xs" onClick={() => send(WRAP_UP)}>Ask for a summary</Button>
        <Button variant="command" size="xs" onClick={() => downloadTranscript(blocks)}>Export transcript</Button>
      </div>
    ) : null;

  return (
    <aside className="advisor" id="advisor" aria-label="Advisor" hidden={!open}>
      <div className="advisor__head">
        <h2 className="advisor__title">Advisor</h2>
        <div className="cluster">
          <select
            className="input select control control-sm"
            data-variant="surface"
            aria-label="Model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
          >
            {modelOptions.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
          <Button variant="command" size="icon" aria-label="Close advisor" onClick={onClose}>
            <LuPanelRightClose />
          </Button>
        </div>
      </div>

      <div className="advisor__body">
        <div className="advisor__log" ref={logRef}>
          <div className="advisor__transcript" ref={transcriptRef}>
            {blocks.map(renderBlock)}
            {thinking}
            {empty}
          </div>
        </div>
        <div className="advisor__jump" hidden={following}>
          <Button variant="primary" size="sm" onClick={jumpToLatest}>
            <StateSwap state={pending !== null} true="Go to the step waiting for approval" false="Jump to the latest" />
          </Button>
        </div>
      </div>

      <div className="advisor__composer">
        <form className="advisor__form" onSubmit={submit}>
          <input
            className="input control advisor__input"
            type={keyMode ? "password" : "text"}
            data-mode={keyMode ? "key" : undefined}
            aria-label={keyMode ? "Anthropic API key" : "Message the advisor"}
            placeholder={keyMode ? "Anthropic API key (sk-ant-...)" : "Ask a question about the data"}
            value={keyMode ? keyDraft : chatDraft}
            onChange={(event) => (keyMode ? setKeyDraft(event.target.value) : setChatDraft(event.target.value))}
            autoFocus={keyMode}
          />
          <Button type="submit" variant="primary" disabled={keyMode ? !keyValid : !chatDraft.trim()}>
            <StateSwap state={keyMode} true="Save key" false="Send" />
          </Button>
          {cancel}
        </form>
        <div className="cluster spread">
          <div className="cluster">
            <span className="advisor__key">{keyLabel}</span>
            <Button variant="command" size="xs" onClick={() => setShowKeyForm(!showKeyForm)}>{keyAction}</Button>
            {revoke}
          </div>
          {quickActions}
        </div>
      </div>
    </aside>
  );
}
