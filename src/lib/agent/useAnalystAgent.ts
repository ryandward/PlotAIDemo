/**
 * Analyst agent — agentic loop with tool use for SQL exploration.
 *
 * Claude acts as a brilliant postdoc who can query the DuckDB database
 * directly. Tool dispatch is handled by a registry of handlers — each
 * tool is a self-contained file in ./handlers/.
 */

import { useRef, useState, useCallback } from "react";
import { query as dbQuery } from "../db";

import type {
  AdvisorBlock,
  PlotBlock,
  PendingToolCall,
  ApiTextContent,
  ApiToolUseContent,
  ApiContentBlock,
  ApiMessage,
  ApiResponse,
} from "./types";

import type { ToolContext } from "./handlers";
import { getHandler } from "./handlers";
import { ALL_TOOLS } from "./tools";
import { buildSystemPrompt, ILLUSTRATOR_PROMPT } from "./prompts";
import {
  trimHistory,
  trimNotes,
  trimQueryLog,
  summarizeQueryResult,
  sanitizeToolPairs,
  friendlyApiError,
} from "./utils";

// ── The hook ────────────────────────────────────────────────────────

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [pending, setPending] = useState<PendingToolCall | null>(null);
  const [processing, setProcessing] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);

  const historyRef = useRef<ApiMessage[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const pendingRef = useRef<PendingToolCall | null>(null);
  const notesRef = useRef<string[]>([]);
  const queryLogRef = useRef<string[]>([]);
  const apiKeyRef = useRef<string>("");
  const sqlSinceVizRef = useRef(0);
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

  // ── Claude API (streaming) ──────────────────────────────────────────

  const callClaude = useCallback(
    async (messages: ApiMessage[], retries = 0): Promise<ApiResponse> => {
      let safeMessages = messages;
      if (messages.length > 0 && messages[messages.length - 1].role === "assistant") {
        safeMessages = [...messages, { role: "user", content: "Continue." }];
      }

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
            messages: safeMessages,
            tools: ALL_TOOLS,
            stream: true,
          }),
        });
      } catch {
        if (retries < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (retries + 1)));
          return callClaude(messages, retries + 1);
        }
        throw new Error("The advisor couldn't connect — check your network and try again.");
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && retries < 2) {
          const retryAfter = res.headers.get("retry-after");
          const wait = retryAfter ? parseInt(retryAfter, 10) * 1000 : res.status >= 500 ? 5000 : 15000;
          await new Promise((r) => setTimeout(r, wait));
          return callClaude(messages, retries + 1);
        }
        const errText = await res.text();

        if (res.status === 400 && errText.includes("tool_use") && retries < 1) {
          console.warn("Orphaned tool_use/tool_result detected — sanitizing history and retrying");
          const sanitized = sanitizeToolPairs(messages);
          historyRef.current = sanitized;
          return callClaude(sanitized, retries + 1);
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
      const sample = data.slice(0, 80);
      const cols = Object.keys(data[0] || {});
      const dataJson = JSON.stringify(sample, null, 2);

      const hdrs: Record<string, string> = { "Content-Type": "application/json" };
      if (apiKeyRef.current) hdrs["x-anthropic-key"] = apiKeyRef.current;

      const res = await fetch("/api/claude/v1/messages", {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify({
          model: "claude-opus-4-6",
          max_tokens: 4096,
          system: ILLUSTRATOR_PROMPT,
          messages: [
            {
              role: "user",
              content: `Data frame (${data.length} rows, columns: ${cols.join(", ")}):\n\`\`\`json\n${dataJson}\n\`\`\`\n\nFigure request: ${description}`,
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
        return render(sql, code, undefined, w, h);
      },
    }),
    [updateBlocks, callIllustrator],
  );

  // ── Process a Claude response: generic tool dispatch ────────────────

  const processResponseRef = useRef<(response: ApiResponse) => Promise<void>>(undefined);

  /** Send tool_result and continue the agentic loop. Uses ref to break circular dep. */
  const sendResultAndContinue = useCallback(
    async (toolUseId: string, content: string, isError?: boolean) => {
      historyRef.current = trimHistory([
        ...historyRef.current,
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: isError }],
        },
      ]);
      try {
        const response = await callClaude(historyRef.current);
        await processResponseRef.current?.(response);
      } catch (err) {
        updateBlocks((prev) => [
          ...prev,
          { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    },
    [callClaude, updateBlocks],
  );

  const processResponse = useCallback(
    async (response: ApiResponse): Promise<void> => {
      if (response.stop_reason === "max_tokens") {
        updateBlocks((prev) => [...prev, { kind: "text", content: "(Response was cut short — continuing...)" }]);
      }

      const toolUse = response.content.find(
        (b): b is ApiToolUseContent => b.type === "tool_use",
      );

      if (!toolUse || response.stop_reason !== "tool_use") {
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return;
      }

      const handler = getHandler(toolUse.name);
      if (!handler) {
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        await sendResultAndContinue(toolUse.id, `Unknown tool: ${toolUse.name}`, true);
        return;
      }

      const ctx = buildToolContext();

      // ── Auto tools: execute immediately, feed result back ──
      if (handler.type === "auto") {
        const { block, result } = await handler.handle(toolUse, ctx);
        if (block) updateBlocks((prev) => [...prev, block]);
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        await sendResultAndContinue(toolUse.id, result);
        return;
      }

      // ── Gated tools: check intercept, then pause for approval ──
      if (handler.type === "gated" && handler.intercept) {
        const intercepted = handler.intercept(toolUse, ctx);
        if (intercepted) {
          updateBlocks((prev) => [...prev, intercepted.block]);
          historyRef.current = trimHistory([
            ...historyRef.current,
            { role: "assistant", content: response.content },
          ]);
          await sendResultAndContinue(toolUse.id, intercepted.toolResult, intercepted.isError);
          return;
        }
      }

      // ── Gated + Vote: create block, set pending, pause ──
      const block = handler.type === "gated" ? handler.createBlock(toolUse) : handler.createBlock(toolUse);
      updateBlocks((prev) => [...prev, block]);

      const pendingCall: PendingToolCall = { toolUseId: toolUse.id, toolName: toolUse.name };
      pendingRef.current = pendingCall;
      setPending(pendingCall);

      historyRef.current = trimHistory([
        ...historyRef.current,
        { role: "assistant", content: response.content },
      ]);
    },
    [updateBlocks, buildToolContext, sendResultAndContinue],
  );

  // Wire up the ref so sendResultAndContinue can call processResponse
  processResponseRef.current = processResponse;

  // ── Run the agentic loop ────────────────────────────────────────────

  const runLoop = useCallback(
    async (messages: ApiMessage[]) => {
      try {
        const response = await callClaude(messages);
        await processResponse(response);
      } catch (err) {
        console.error("Analyst agent error:", err);
        updateBlocks((prev) => [
          ...prev,
          { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    },
    [callClaude, processResponse, updateBlocks],
  );

  // ── Queue management ────────────────────────────────────────────────

  const drainQueue = useCallback(async () => {
    if (processingRef.current || pendingRef.current || queueRef.current.length === 0) return;
    processingRef.current = true;
    setProcessing(true);

    while (queueRef.current.length > 0) {
      const text = queueRef.current.shift()!;
      updateBlocks((prev) => [...prev, { kind: "user", content: text }]);
      const userMsg: ApiMessage = { role: "user", content: text };
      historyRef.current = trimHistory([...historyRef.current, userMsg]);

      await runLoop(historyRef.current);

      if (pendingRef.current != null) break;
    }

    processingRef.current = false;
    setProcessing(false);
  }, [runLoop, updateBlocks]);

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

    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user" as const,
        content: [
          {
            type: "tool_result" as const,
            tool_use_id: p.toolUseId,
            content: "Query cancelled — new data just came in. Respond to the new parameters instead.",
          },
        ],
      },
    ]);

    pendingRef.current = null;
    setPending(null);
  }, [updateBlocks]);

  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);

      if (pendingRef.current && !processingRef.current) {
        cancelPending();
        drainQueue();
        return;
      }

      if (!processingRef.current && !pendingRef.current) {
        drainQueue();
      }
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

    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: p.toolUseId, content: toolResult }],
      },
    ]);

    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);
    } catch (err) {
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }

    processingRef.current = false;
    setProcessing(false);
    drainQueue();
  }, [callClaude, processResponse, updateBlocks, buildToolContext, drainQueue]);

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

      historyRef.current = trimHistory([
        ...historyRef.current,
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: p.toolUseId, content: toolResult }],
        },
      ]);

      try {
        const response = await callClaude(historyRef.current);
        await processResponse(response);
      } catch (err) {
        updateBlocks((prev) => [
          ...prev,
          { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }

      processingRef.current = false;
      setProcessing(false);
      drainQueue();
    },
    [callClaude, processResponse, updateBlocks, buildToolContext, drainQueue],
  );

  // ── Post-render plot actions ────────────────────────────────────────

  const plotAction = useCallback(
    (toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => {
      const messages: Record<string, string> = {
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

      send(messages[action]);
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

      try {
        const { renderGgplot } = await import("../webr");
        const imageUrl = await renderGgplot(block.sql, block.code, undefined, width, height);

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

  // ── API key management ──────────────────────────────────────────────

  const setApiKey = useCallback(
    (key: string) => {
      apiKeyRef.current = key;
      setNeedsKey(false);
      queueRef.current = [];

      if (historyRef.current.length > 0) {
        processingRef.current = true;
        setProcessing(true);
        runLoop(historyRef.current).then(() => {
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
  };
}
