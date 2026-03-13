/**
 * Analyst agent — agentic loop with tool use for SQL exploration.
 *
 * Claude acts as a brilliant postdoc who can query the DuckDB database
 * directly. Tool dispatch is handled by a registry of handlers — each
 * tool is a self-contained file in ./handlers/.
 *
 * Message history is sanitized by a pure functional pipeline
 * (historySanitizer) as a pre-flight before every API call.
 */

import { useRef, useState, useCallback, useEffect } from "react";
import { query as dbQuery } from "../db";

import type {
  AdvisorBlock,
  PlotBlock,
  PendingToolCall,
  ApiMessage,
  ApiTextContent,
  ApiToolUseContent,
  ApiToolResultContent,
  ApiContentBlock,
  ApiResponse,
} from "./types";

import { sanitizeHistory } from "./historySanitizer";
import type { ToolContext } from "./handlers";
import { getHandler } from "./handlers";
import { ALL_TOOLS } from "./tools";
import { buildSystemPrompt, buildIllustratorPrompt } from "./prompts";
import {
  trimNotes,
  trimQueryLog,
  summarizeQueryResult,
  friendlyApiError,
} from "./utils";

// ── Message construction helpers ─────────────────────────────────────

const MAX_TOOL_RESULT_CHARS = 12_000;

/** Build a tool_result user message, truncating oversized content. */
function toolResultMsg(
  toolUseId: string,
  content: string,
  isError?: boolean,
): ApiMessage {
  let body = content;
  if (content.length > MAX_TOOL_RESULT_CHARS) {
    body =
      content.slice(0, MAX_TOOL_RESULT_CHARS) +
      `\n\n[Truncated — ${content.length} chars total. Use write_note to save key findings.]`;
  }
  const block: ApiToolResultContent = {
    type: "tool_result",
    tool_use_id: toolUseId,
    content: body,
  };
  if (isError) block.is_error = true;
  return { role: "user", content: [block] };
}

// ── The hook ────────────────────────────────────────────────────────

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [messages, setMessages] = useState<ApiMessage[]>([]);
  const [pending, setPending] = useState<PendingToolCall | null>(null);
  const [processing, setProcessing] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);

  // messagesRef mirrors useState for async reads (avoids stale closures).
  // Source of truth is `messages` state; this ref is a read cache only.
  const messagesRef = useRef<ApiMessage[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const pendingRef = useRef<PendingToolCall | null>(null);
  const notesRef = useRef<string[]>([]);
  const queryLogRef = useRef<string[]>([]);
  const apiKeyRef = useRef<string>("");
  const sqlSinceVizRef = useRef(0);
  const rPackagesRef = useRef<string[]>([]);

  // Fetch R package list from server once on mount
  useEffect(() => {
    fetch("/api/r-packages")
      .then((r) => r.json())
      .then((data) => { rPackagesRef.current = data.packages; })
      .catch(() => { /* server unavailable — illustrator will use empty list */ });
  }, []);
  const sqlCacheRef = useRef<Map<string, string>>(new Map());

  // Keep blocksRef in sync so async code sees latest value
  const updateBlocks = useCallback(
    (updater: (prev: AdvisorBlock[]) => AdvisorBlock[]) => {
      setBlocks((prev) => {
        const next = updater(prev);
        blocksRef.current = next;
        return next;
      });
    },
    [],
  );

  // ── History helpers (sanitizer is READ-TIME only, in callClaude) ───

  /** Append one or more messages to raw history. No sanitization here —
   *  intermediate states (e.g. pending tool approval) are intentionally
   *  allowed to have trailing tool_use without tool_result. The sanitizer
   *  runs as a pre-flight in callClaude before the payload hits the API.
   *
   *  The ref is updated synchronously so callClaude always reads current
   *  data — we do NOT rely on React's updater timing. */
  const appendToHistory = useCallback((...newMsgs: ApiMessage[]) => {
    messagesRef.current = [...messagesRef.current, ...newMsgs];
    setMessages(messagesRef.current);
  }, []);

  // ── Claude API (streaming) ──────────────────────────────────────────

  const callClaude = useCallback(
    async (retries = 0): Promise<ApiResponse> => {
      // Pre-flight: sanitize current history for the API payload
      const safePayload = sanitizeHistory(messagesRef.current);

      let res: Response;
      try {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKeyRef.current) headers["x-anthropic-key"] = apiKeyRef.current;
        res = await fetch("/api/claude/v1/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: "claude-opus-4-6",
            max_tokens: 16384,
            system: buildSystemPrompt(notesRef.current, queryLogRef.current, sqlSinceVizRef.current),
            messages: safePayload,
            tools: ALL_TOOLS,
            stream: true,
          }),
        });
      } catch {
        if (retries < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (retries + 1)));
          return callClaude(retries + 1);
        }
        throw new Error("The advisor couldn't connect — check your network and try again.");
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && retries < 2) {
          const retryAfter = res.headers.get("retry-after");
          const wait = retryAfter ? parseInt(retryAfter, 10) * 1000 : res.status >= 500 ? 5000 : 15000;
          await new Promise((r) => setTimeout(r, wait));
          return callClaude(retries + 1);
        }
        const errText = await res.text();

        if (res.status === 400 && errText.includes("tool_use") && retries < 1) {
          console.warn("[sanitizeHistory] API rejected payload — retrying", safePayload.length, "messages");
          return callClaude(retries + 1);
        }

        if (res.status === 400 || res.status === 401) {
          try {
            const parsed = JSON.parse(errText);
            const msg: string = parsed?.error?.message ?? "";
            if (msg.includes("credit balance") || msg.includes("billing") || parsed?.error?.type === "authentication_error") {
              setNeedsKey(true);
            }
          } catch {
            /* not JSON */
          }
        }

        throw new Error(friendlyApiError(res.status, errText));
      }

      // ── Parse SSE stream ──
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";
      const contentBlocks: ApiContentBlock[] = [];
      const toolJsonBuffers = new Map<number, string>();
      let stopReason = "end_turn";

      let streamingText = "";
      let hasStreamingBlock = false;
      let flushRaf = 0;

      const flushText = () => {
        flushRaf = 0;
        if (!hasStreamingBlock) return;
        const t = streamingText;
        updateBlocks((prev) => {
          for (let i = prev.length - 1; i >= 0; i--) {
            if (prev[i].kind === "text") {
              const updated = [...prev];
              updated[i] = { kind: "text", content: t };
              return updated;
            }
          }
          return prev;
        });
      };

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });

          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop()!;

          for (const line of lines) {
            if (!line.startsWith("data: ") || line === "data: [DONE]") continue;
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let evt: any;
            try {
              evt = JSON.parse(line.slice(6));
            } catch {
              continue;
            }

            switch (evt.type) {
              case "content_block_start": {
                const cb = evt.content_block;
                if (cb.type === "text") {
                  contentBlocks[evt.index] = { type: "text", text: "" };
                  streamingText = "";
                  hasStreamingBlock = true;
                  updateBlocks((prev) => [...prev, { kind: "text", content: "" }]);
                } else if (cb.type === "tool_use") {
                  contentBlocks[evt.index] = { type: "tool_use", id: cb.id, name: cb.name, input: {} };
                  toolJsonBuffers.set(evt.index, "");
                }
                break;
              }
              case "content_block_delta": {
                if (evt.delta.type === "text_delta") {
                  (contentBlocks[evt.index] as ApiTextContent).text += evt.delta.text;
                  streamingText = (contentBlocks[evt.index] as ApiTextContent).text;
                  if (!flushRaf) flushRaf = requestAnimationFrame(flushText);
                } else if (evt.delta.type === "input_json_delta") {
                  const buf = toolJsonBuffers.get(evt.index) ?? "";
                  toolJsonBuffers.set(evt.index, buf + evt.delta.partial_json);
                }
                break;
              }
              case "content_block_stop": {
                const json = toolJsonBuffers.get(evt.index);
                if (json != null) {
                  try {
                    (contentBlocks[evt.index] as ApiToolUseContent).input = JSON.parse(json);
                  } catch {
                    /* bad JSON */
                  }
                  toolJsonBuffers.delete(evt.index);
                }
                if (hasStreamingBlock && contentBlocks[evt.index]?.type === "text") {
                  if (flushRaf) {
                    cancelAnimationFrame(flushRaf);
                    flushRaf = 0;
                  }
                  flushText();
                  hasStreamingBlock = false;
                }
                break;
              }
              case "message_delta": {
                if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason;
                break;
              }
            }
          }
        }
      } finally {
        if (flushRaf) {
          cancelAnimationFrame(flushRaf);
          flushText();
        }
      }

      return { content: contentBlocks, stop_reason: stopReason };
    },
    [updateBlocks],
  );

  // ── Illustrator agent (stateless, one-shot) ─────────────────────────

  const callIllustrator = useCallback(
    async (
      data: Record<string, unknown>[],
      description: string,
    ): Promise<{ rejected: boolean; reason?: string; code?: string }> => {
      const cols = Object.keys(data[0] || {});
      // Send schema only — illustrator never explores raw data.
      // A handful of rows for type inference, not for understanding distributions.
      const schemaRows = JSON.stringify(data.slice(0, 3), null, 2);

      const hdrs: Record<string, string> = { "Content-Type": "application/json" };
      if (apiKeyRef.current) hdrs["x-anthropic-key"] = apiKeyRef.current;

      const res = await fetch("/api/claude/v1/messages", {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({
          model: "claude-opus-4-6",
          max_tokens: 4096,
          system: buildIllustratorPrompt(rPackagesRef.current),
          messages: [
            {
              role: "user",
              content: `Data frame: ${data.length} rows, columns: ${cols.join(", ")}\n\nSchema sample (3 rows for column types only — do NOT use these values):\n\`\`\`json\n${schemaRows}\n\`\`\`\n\nFigure request: ${description}`,
            },
          ],
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(friendlyApiError(res.status, errText));
      }

      const response: ApiResponse = await res.json();
      const text = response.content
        .filter((b): b is ApiTextContent => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();

      if (text.startsWith("REJECT:")) {
        return { rejected: true, reason: text.slice(7).trim() };
      }

      const codeMatch = text.match(/```(?:r|R)?\n([\s\S]*?)```/);
      const code = codeMatch ? codeMatch[1].trim() : text;
      return { rejected: false, code };
    },
    [],
  );

  // ── ToolContext factory (bridges handlers ↔ React state) ────────────

  const buildToolContext = useCallback(
    (): ToolContext => ({
      dbQuery: dbQuery as (sql: string) => Promise<Record<string, unknown>[]>,
      getBlock: (id) =>
        blocksRef.current.find(
          (b) => "toolUseId" in b && (b as { toolUseId: string }).toolUseId === id,
        ),
      updateBlock: (id, patch) =>
        updateBlocks((prev) =>
          prev.map((b) =>
            "toolUseId" in b && (b as { toolUseId: string }).toolUseId === id
              ? ({ ...b, ...patch } as AdvisorBlock)
              : b,
          ),
        ),
      get notes() {
        return notesRef.current;
      },
      addNote: (note) => {
        notesRef.current = trimNotes([...notesRef.current, note]);
      },
      logQueryResult: (reasoning, rows) => {
        queryLogRef.current = trimQueryLog([
          ...queryLogRef.current,
          summarizeQueryResult(reasoning, rows),
        ]);
      },
      get sqlCache() {
        return sqlCacheRef.current;
      },
      cacheSql: (key, json) => sqlCacheRef.current.set(key, json),
      callIllustrator,
      renderGgplot: async (sql, code, w, h) => {
        const { renderGgplot: render } = await import("../webr");
        return await render(sql, code, undefined, w, h);
      },
    }),
    [updateBlocks, callIllustrator],
  );

  // ── Continue the agentic loop after a tool_result ───────────────────

  const processResponseRef = useRef<(response: ApiResponse) => Promise<void>>(undefined);

  const continueLoop = useCallback(async () => {
    try {
      const response = await callClaude();
      await processResponseRef.current?.(response);
    } catch (err) {
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }
  }, [callClaude, updateBlocks]);

  // ── Process a Claude response: generic tool dispatch ────────────────

  const processResponse = useCallback(
    async (response: ApiResponse): Promise<void> => {
      if (response.stop_reason === "max_tokens") {
        updateBlocks((prev) => [...prev, { kind: "text", content: "(Response was cut short — continuing...)" }]);
      }

      const toolUse = response.content.find(
        (b): b is ApiToolUseContent => b.type === "tool_use",
      );

      if (!toolUse || response.stop_reason !== "tool_use") {
        appendToHistory({ role: "assistant", content: response.content });
        return;
      }

      const handler = getHandler(toolUse.name);
      if (!handler) {
        appendToHistory(
          { role: "assistant", content: response.content },
          toolResultMsg(toolUse.id, `Unknown tool: ${toolUse.name}`, true),
        );
        await continueLoop();
        return;
      }

      const ctx = buildToolContext();

      // ── Auto tools: execute immediately, feed result back ──
      if (handler.type === "auto") {
        const { block, result } = await handler.handle(toolUse, ctx);
        if (block) updateBlocks((prev) => [...prev, block]);
        appendToHistory(
          { role: "assistant", content: response.content },
          toolResultMsg(toolUse.id, result),
        );
        await continueLoop();
        return;
      }

      // ── Gated tools: check intercept, then pause for approval ──
      if (handler.type === "gated" && handler.intercept) {
        const intercepted = handler.intercept(toolUse, ctx);
        if (intercepted) {
          updateBlocks((prev) => [...prev, intercepted.block]);
          appendToHistory(
            { role: "assistant", content: response.content },
            toolResultMsg(toolUse.id, intercepted.toolResult, intercepted.isError),
          );
          await continueLoop();
          return;
        }
      }

      // ── Gated + Vote: create block, set pending, pause ──
      const block = handler.type === "gated" ? handler.createBlock(toolUse) : handler.createBlock(toolUse);
      updateBlocks((prev) => [...prev, block]);

      const pendingCall: PendingToolCall = { toolUseId: toolUse.id, toolName: toolUse.name };
      pendingRef.current = pendingCall;
      setPending(pendingCall);

      // Push assistant message but NOT the tool_result — that comes after approval
      appendToHistory({ role: "assistant", content: response.content });
    },
    [updateBlocks, buildToolContext, continueLoop, appendToHistory],
  );

  processResponseRef.current = processResponse;

  // ── Run the agentic loop ────────────────────────────────────────────

  const runLoop = useCallback(async () => {
    try {
      const response = await callClaude();
      await processResponse(response);
    } catch (err) {
      console.error("Analyst agent error:", err);
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }
  }, [callClaude, processResponse, updateBlocks]);

  // ── Queue management ────────────────────────────────────────────────

  const drainQueue = useCallback(async () => {
    if (processingRef.current || pendingRef.current || queueRef.current.length === 0) return;
    processingRef.current = true;
    setProcessing(true);

    while (queueRef.current.length > 0) {
      const text = queueRef.current.shift()!;
      updateBlocks((prev) => [...prev, { kind: "user", content: text }]);

      // First message of session: prepend context to the user's message
      if (messagesRef.current.length === 0) {
        const notes = notesRef.current;
        const prefix = notes.length > 0
          ? `Session resumed. Prior findings:\n${notes.join("\n")}\n\n`
          : "Session initialized. No prior data exists.\n\n";
        appendToHistory({ role: "user", content: prefix + text });
      } else {
        appendToHistory({ role: "user", content: text });
      }

      await runLoop();

      if (pendingRef.current != null) break;
    }

    processingRef.current = false;
    setProcessing(false);
  }, [runLoop, updateBlocks, appendToHistory]);

  const cancelPending = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;

    updateBlocks((prev) =>
      prev.map((b) =>
        "toolUseId" in b && (b as { toolUseId: string }).toolUseId === p.toolUseId
          ? ({ ...b, status: "error", error: "Skipped — parameters changed" } as AdvisorBlock)
          : b,
      ),
    );

    appendToHistory(
      toolResultMsg(p.toolUseId, "Query cancelled — new data just came in. Respond to the new parameters instead."),
    );

    pendingRef.current = null;
    setPending(null);
  }, [updateBlocks, appendToHistory]);

  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);

      // If waiting for tool approval, cancel it and drain immediately
      if (pendingRef.current) {
        cancelPending();
        drainQueue();
        return;
      }

      // If idle, start draining
      if (!processingRef.current) {
        drainQueue();
      }
      // If processing, the message sits in the queue. drainQueue's while loop
      // will pick it up after the current runLoop() resolves — no explicit
      // signal needed because drainQueue already loops over queueRef.
    },
    [drainQueue, cancelPending],
  );

  // ── Tool approval (gated tools) ─────────────────────────────────────

  const approveTool = useCallback(async () => {
    const p = pendingRef.current;
    if (!p) return;

    const handler = getHandler(p.toolName);
    if (!handler || handler.type !== "gated") return;

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;

    updateBlocks((prev) =>
      prev.map((b) =>
        "toolUseId" in b && (b as { toolUseId: string }).toolUseId === p.toolUseId
          ? ({ ...b, status: "running" } as AdvisorBlock)
          : b,
      ),
    );

    const ctx = buildToolContext();
    let toolResult: string;

    try {
      toolResult = await handler.execute(p.toolUseId, ctx);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toolResult = `Error: ${errMsg}`;
      updateBlocks((prev) =>
        prev.map((b) =>
          "toolUseId" in b && (b as { toolUseId: string }).toolUseId === p.toolUseId
            ? ({ ...b, status: "error", error: errMsg } as AdvisorBlock)
            : b,
        ),
      );
    }

    if (handler.vizTracking === "viz") sqlSinceVizRef.current = 0;
    else sqlSinceVizRef.current++;

    appendToHistory(toolResultMsg(p.toolUseId, toolResult));
    await continueLoop();

    processingRef.current = false;
    setProcessing(false);
    drainQueue();
  }, [continueLoop, updateBlocks, buildToolContext, drainQueue, appendToHistory]);

  // ── Figure voting (vote tools) ──────────────────────────────────────

  const feedbackPlot = useCallback(
    async (vote: "up" | "down") => {
      const p = pendingRef.current;
      if (!p) return;

      const handler = getHandler(p.toolName);
      if (!handler || handler.type !== "vote") return;

      pendingRef.current = null;
      setPending(null);
      setProcessing(true);
      processingRef.current = true;

      if (handler.vizTracking === "viz") sqlSinceVizRef.current = 0;

      const ctx = buildToolContext();
      let toolResult: string;

      try {
        toolResult = vote === "up"
          ? await handler.executeUp(p.toolUseId, ctx)
          : await handler.executeDown(p.toolUseId, ctx);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        toolResult = `Error: ${errMsg}`;
        updateBlocks((prev) =>
          prev.map((b) =>
            "toolUseId" in b && (b as { toolUseId: string }).toolUseId === p.toolUseId
              ? ({ ...b, status: "error", error: errMsg } as AdvisorBlock)
              : b,
          ),
        );
      }

      appendToHistory(toolResultMsg(p.toolUseId, toolResult));
      await continueLoop();

      processingRef.current = false;
      setProcessing(false);
      drainQueue();
    },
    [continueLoop, updateBlocks, buildToolContext, drainQueue, appendToHistory],
  );

  // ── Post-render plot actions ────────────────────────────────────────

  const plotAction = useCallback(
    (toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => {
      const actionMessages: Record<string, string> = {
        retry:
          "The last figure had rendering issues or looked wrong. Try the SAME biological question again with request_figure — same data, but the illustrator should try cleaner R code.",
        different:
          "The last figure didn't tell the story well. Try a DIFFERENT visualization strategy for the same biological question — different plot type, different faceting, different angle on the same data.",
        reject:
          "Colleague REJECTED the last rendered figure after reviewing it. It does not belong in the paper. Do NOT revise it or attempt a similar visualization. Pivot to a completely new biological question you haven't explored yet.",
        keep_going:
          "That figure was great — it belongs in the paper. Now build on what it revealed. What's the next biological question that follows from this finding?",
      };

      if (action === "reject" || action === "keep_going") {
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId
              ? { ...b, feedback: action === "reject" ? ("down" as const) : ("up" as const) }
              : b,
          ),
        );
      }

      send(actionMessages[action]);
    },
    [updateBlocks, send],
  );

  // ── Re-render a completed plot at a new pixel size ──────────────────

  const reRenderPlot = useCallback(
    async (toolUseId: string, width: number, height: number): Promise<void> => {
      const block = blocksRef.current.find(
        (b): b is PlotBlock => b.kind === "plot" && b.toolUseId === toolUseId,
      );
      if (!block?.code) return;

      // httpgd mode: resize is just a URL swap — no R re-execution
      if (block.plotIndex != null) {
        const { httpgdUrl } = await import("../webr");
        const imageUrl = httpgdUrl(block.plotIndex, width, height);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId ? { ...b, imageUrl } : b,
          ),
        );
        return;
      }

      // PNG fallback: full re-render
      try {
        const { renderGgplot } = await import("../webr");
        const { imageUrl } = await renderGgplot(block.sql, block.code, undefined, width, height);

        if (block.imageUrl) URL.revokeObjectURL(block.imageUrl);

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId ? { ...b, imageUrl } : b,
          ),
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId
              ? { ...b, status: "error" as const, error: `Re-render failed: ${errMsg}` }
              : b,
          ),
        );
      }
    },
    [updateBlocks],
  );

  // ── Test plot (exercises full render pipeline without Claude) ────────

  const testPlot = useCallback(
    async (sql: string, code: string) => {
      const toolUseId = `test-plot-${Date.now()}`;
      const block: PlotBlock = {
        kind: "plot",
        toolUseId,
        title: "Test Plot",
        sql,
        code,
        status: "rendering",
        feedback: "up",
      };
      updateBlocks((prev) => [...prev, block]);

      try {
        const { renderGgplot } = await import("../webr");
        const { imageUrl, plotIndex } = await renderGgplot(sql, code);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId
              ? { ...b, status: "done" as const, imageUrl, plotIndex }
              : b,
          ),
        );
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === toolUseId
              ? { ...b, status: "error" as const, error: errMsg }
              : b,
          ),
        );
      }
    },
    [updateBlocks],
  );

  // ── API key management ──────────────────────────────────────────────

  const setApiKey = useCallback(
    (key: string) => {
      apiKeyRef.current = key;
      setNeedsKey(false);
      queueRef.current = [];

      if (messagesRef.current.length > 0) {
        processingRef.current = true;
        setProcessing(true);
        runLoop().then(() => {
          processingRef.current = false;
          setProcessing(false);
        });
      }
    },
    [runLoop],
  );

  return {
    blocks,
    pending,
    processing,
    needsKey,
    send,
    approveTool,
    feedbackPlot,
    plotAction,
    reRenderPlot,
    setApiKey,
    testPlot,
  };
}
