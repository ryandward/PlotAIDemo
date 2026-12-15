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

import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaMessage,
  BetaToolResultBlockParam,
  BetaToolUseBlock,
} from "@anthropic-ai/sdk/resources/beta/messages";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { claude, describeAiError, keyHeaders } from "../aiClient";
import { findDeferredWork } from "./deferredWork";
import { CUT_OFF_MESSAGE, MAX_FOLLOW_UPS, decideTurnEnd } from "./stopCheck";
import { clearAiError, reportAiError } from "../aiErrorStore";
import { clearSharedAiApiKey, setSharedAiApiKey } from "../aiKeyStore";
import { AGENT_MODEL_OPTIONS, DEFAULT_AGENT_MODEL, type AgentModel } from "../claudeModels";
import { query as dbQuery } from "../db";

import type {
  AdvisorBlock,
  ConversationTurn,
  PendingToolCall,
  PlotBlock,
} from "./types";

import type { ToolContext, ToolOutput } from "./handlers";
import { getHandler } from "./handlers";
import { sanitizeHistory } from "./historySanitizer";
import { buildIllustratorPrompt, buildSystemPrompt } from "./prompts";
import { ALL_TOOLS } from "./tools";
import {
  summarizeQueryResult,
  trimNotes,
  trimQueryLog,
} from "./utils";

// ── Message construction helpers ─────────────────────────────────────

const MAX_TOOL_RESULT_CHARS = 12_000;

/** Build a tool_result user message, truncating oversized text. A figure's image rides along with its text. */
function toolResultMsg(
  toolUseId: string,
  output: ToolOutput,
  isError?: boolean,
): ConversationTurn {
  const text = typeof output === "string" ? output : output.text;
  let body = text;
  if (text.length > MAX_TOOL_RESULT_CHARS) {
    body =
      text.slice(0, MAX_TOOL_RESULT_CHARS) +
      `\n\n[Truncated: ${text.length} chars in total. Summarize with run_r instead of reading more rows.]`;
  }
  const block: BetaToolResultBlockParam = {
    type: "tool_result",
    tool_use_id: toolUseId,
    content:
      typeof output === "string"
        ? body
        : [
            { type: "text", text: body },
            { type: "image", source: { type: "base64", media_type: output.image.mediaType, data: output.image.base64 } },
          ],
  };
  if (isError) block.is_error = true;
  return { role: "user", content: [block] };
}

// ── The hook ────────────────────────────────────────────────────────

// ── Loop reducer: queue, processing, and pending in one place ─────────

interface LoopState {
  queue: string[];
  processing: boolean;
  pending: PendingToolCall | null;
}

type LoopAction =
  | { type: "ENQUEUE"; text: string }
  | { type: "DRAIN_START" }
  | { type: "DRAIN_DONE" }
  | { type: "SET_PENDING"; pending: PendingToolCall }
  | { type: "CANCEL_PENDING" }
  | { type: "RESOLVE_PENDING" };

function loopReducer(state: LoopState, action: LoopAction): LoopState {
  switch (action.type) {
    case "ENQUEUE":
      return { ...state, queue: [...state.queue, action.text] };
    case "DRAIN_START":
      return { ...state, queue: [], processing: true };
    case "DRAIN_DONE":
      return { ...state, processing: false };
    case "SET_PENDING":
      return { ...state, pending: action.pending, processing: false };
    case "CANCEL_PENDING":
      return { ...state, pending: null };
    case "RESOLVE_PENDING":
      return { ...state, pending: null, processing: true };
  }
}

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [messages, setMessages] = useState<ConversationTurn[]>([]);
  const [needsKey, setNeedsKey] = useState<"setup" | "error" | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [model, setModelState] = useState<AgentModel>(DEFAULT_AGENT_MODEL);
  const serverHasKeyRef = useRef(false);

  const [loop, _rawDispatchLoop] = useReducer(loopReducer, {
    queue: [],
    processing: false,
    pending: null,
  });

  // Synchronous dispatch: updates the ref instantly so async code never
  // reads stale state, then tells React to render.
  const loopRef = useRef(loop);
  const dispatchLoop = useCallback((action: LoopAction) => {
    loopRef.current = loopReducer(loopRef.current, action);
    _rawDispatchLoop(action);
  }, []);

  // messagesRef mirrors useState for async reads (avoids stale closures).
  // Source of truth is `messages` state; this ref is a read cache only.
  const messagesRef = useRef<ConversationTurn[]>([]);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const notesRef = useRef<string[]>([]);
  const queryLogRef = useRef<string[]>([]);
  const apiKeyRef = useRef<string>("");
  const modelRef = useRef<AgentModel>(DEFAULT_AGENT_MODEL);
  const sqlSinceVizRef = useRef(0);
  // The question being answered, and how many times it has already sent the
  // advisor back to finish. Both restart with each thing the reader asks.
  const questionRef = useRef("");
  const followUpsRef = useRef(0);
  // Where in the transcript the current question starts, so the figures drawn
  // for it can be counted when its turn ends.
  const questionStartRef = useRef(0);
  const rPackagesRef = useRef<string[]>([]);

  const setModel = useCallback((nextModel: string) => {
    const validModel = AGENT_MODEL_OPTIONS.find((m) => m === nextModel) ?? DEFAULT_AGENT_MODEL;
    modelRef.current = validModel;
    setModelState(validModel);
  }, []);

  // Fetch R package list and advisor status from server once on mount
  useEffect(() => {
    fetch("/api/r-packages")
      .then((r) => r.json())
      .then((data) => { rPackagesRef.current = data.packages; })
      .catch(() => { /* server unavailable — illustrator will use empty list */ });

    fetch("/api/advisor-status")
      .then((r) => r.json())
      .then((data) => {
        serverHasKeyRef.current = !!data.keyConfigured;
        if (!data.keyConfigured && !apiKeyRef.current) {
          // Only show setup if an error hasn't already been set (race condition)
          setNeedsKey((prev) => prev ?? "setup");
        }
      })
      .catch(() => { /* server unavailable — will fail on first call anyway */ });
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
  const appendToHistory = useCallback((...newMsgs: ConversationTurn[]) => {
    messagesRef.current = [...messagesRef.current, ...newMsgs];
    setMessages(messagesRef.current);
  }, []);

  // ── Claude API (streaming) ──────────────────────────────────────────

  const callClaude = useCallback(async (): Promise<BetaMessage> => {
    const stream = claude.beta.messages.stream(
      {
        model: modelRef.current,
        // The reply streams, so a large ceiling cannot time out. Thinking counts
        // toward it, and a long write-up at high effort needs the room.
        max_tokens: 64000,
        betas: ["thinking-binding-controls-2026-08-01"],
        // The system prompt is rebuilt every request and sanitizeHistory trims and
        // merges turns, both of which invalidate earlier thinking blocks. drop_block
        // makes the API discard those blocks instead of rejecting the request.
        thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
        output_config: { effort: "high" },
        system: buildSystemPrompt(notesRef.current, queryLogRef.current, sqlSinceVizRef.current),
        messages: sanitizeHistory(messagesRef.current),
        tools: ALL_TOOLS,
        // processResponse runs one tool per turn; extra parallel calls would get no result.
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
      },
      keyHeaders(apiKeyRef.current),
    );

    // Each text block gets its own chat bubble, repainted at most once per frame.
    let streamingText = "";
    let flushRaf = 0;
    const flushText = () => {
      flushRaf = 0;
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
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "text") {
          streamingText = "";
          updateBlocks((prev) => [...prev, { kind: "text", content: "" }]);
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          streamingText += event.delta.text;
          if (!flushRaf) flushRaf = requestAnimationFrame(flushText);
        } else if (event.type === "content_block_stop" && flushRaf) {
          cancelAnimationFrame(flushRaf);
          flushText();
        }
      }
      const message = await stream.finalMessage();
      clearAiError();
      return message;
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        setKeyError(err.apiMessage ?? describeAiError(err));
        setNeedsKey("error");
      } else if (err instanceof Anthropic.BadRequestError && /credit balance|billing/i.test(err.apiMessage ?? "")) {
        // A key was supplied but can't pay: re-prompt only if it was the server's key.
        setKeyError(err.apiMessage);
        if (!apiKeyRef.current) setNeedsKey("error");
      }
      const message = describeAiError(err);
      reportAiError(message);
      throw new Error(message);
    } finally {
      if (flushRaf) {
        cancelAnimationFrame(flushRaf);
        flushText();
      }
    }
  }, [updateBlocks]);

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

      let response: Anthropic.Message;
      try {
        response = await claude.messages.create(
          {
            model: modelRef.current,
            // Adaptive thinking is on by default and counts toward max_tokens.
            max_tokens: 16000,
            system: buildIllustratorPrompt(rPackagesRef.current),
            messages: [
              {
                role: "user",
                content: `Data frame: ${data.length} rows, columns: ${cols.join(", ")}\n\nSchema sample (3 rows for column types only — do NOT use these values):\n\`\`\`json\n${schemaRows}\n\`\`\`\n\nFigure request: ${description}`,
              },
            ],
          },
          keyHeaders(apiKeyRef.current),
        );
      } catch (err) {
        const message = describeAiError(err);
        reportAiError(message);
        throw new Error(message);
      }

      clearAiError();

      const text = response.content
        .flatMap((b) => (b.type === "text" ? [b.text] : []))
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
      figureImage: async (rendered) => {
        const { figureAsPng } = await import("../webr");
        const base64 = await figureAsPng(rendered);
        return base64 === null ? null : { mediaType: "image/png", base64 };
      },
    }),
    [updateBlocks, callIllustrator],
  );

  // ── Continue the agentic loop after a tool_result ───────────────────

  const processResponseRef = useRef<(response: BetaMessage) => Promise<void>>(undefined);

  const continueLoop = useCallback(async () => {
    try {
      const response = await callClaude();
      await processResponseRef.current?.(response);
    } catch (err) {
      if (!needsKey && !keyError) {
        updateBlocks((prev) => [
          ...prev,
          { kind: "error" as const, content: err instanceof Error ? err.message : String(err) },
        ]);
      }
    }
  }, [callClaude, updateBlocks]);

  // ── A turn the advisor ended: let it end, or send it back ───────────

  /**
   * The advisor ending its turn is a claim that the work is finished, and the
   * loop checks the claim instead of trusting it. A reply cut off by the
   * output limit is continued. A reply that names work it could have done is
   * sent back to do it (see stopCheck.ts). Both are bounded per question.
   */
  const endTurnOrContinue = useCallback(
    async (response: BetaMessage): Promise<void> => {
      const sendBack = async (message: string, note: string): Promise<void> => {
        followUpsRef.current++;
        updateBlocks((prev) => [...prev, { kind: "note", content: note }]);
        appendToHistory({ role: "user", content: message });
        await continueLoop();
      };
      const canFollowUp = followUpsRef.current < MAX_FOLLOW_UPS;

      if (response.stop_reason === "max_tokens") {
        if (canFollowUp) {
          await sendBack(CUT_OFF_MESSAGE, "The reply reached the output limit, so the advisor was asked to continue it.");
        } else {
          updateBlocks((prev) => [...prev, { kind: "note", content: "The reply reached the output limit and was cut off." }]);
        }
        return;
      }

      if (response.stop_reason !== "end_turn" || !canFollowUp) return;
      const reply = response.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("\n")
        .trim();
      if (reply === "") return;

      let deferred: string[];
      try {
        const figuresDrawn = blocksRef.current
          .slice(questionStartRef.current)
          .filter((block) => (block.kind === "plot" && block.imageUrl !== undefined) || (block.kind === "heatmap" && block.status === "done")).length;
        deferred = await findDeferredWork({
          model: modelRef.current,
          question: questionRef.current,
          reply,
          figuresDrawn,
          apiKey: apiKeyRef.current || undefined,
        });
      } catch (err) {
        // The reply itself arrived, so a failed review must not turn it into
        // an error. The turn ends as the advisor left it.
        console.warn("Stop check failed:", err);
        return;
      }

      const end = decideTurnEnd(deferred, followUpsRef.current);
      if (end.action === "finish") return;
      // The reader asked something new while the review ran. Their question
      // comes first, and the follow-up would only delay it.
      if (loopRef.current.queue.length > 0) return;
      await sendBack(end.message, end.note);
    },
    [updateBlocks, appendToHistory, continueLoop],
  );

  // ── Process a Claude response: generic tool dispatch ────────────────

  const processResponse = useCallback(
    async (response: BetaMessage): Promise<void> => {
      // A refusal carries empty or partial content, so it never enters history.
      if (response.stop_reason === "refusal") {
        updateBlocks((prev) => [
          ...prev,
          { kind: "error", content: "Claude declined this request. Try rephrasing it." },
        ]);
        return;
      }

      const toolUse = response.content.find(
        (b): b is BetaToolUseBlock => b.type === "tool_use",
      );

      if (!toolUse || response.stop_reason !== "tool_use") {
        appendToHistory({ role: "assistant", content: response.content });
        await endTurnOrContinue(response);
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
      dispatchLoop({ type: "SET_PENDING", pending: pendingCall });

      // Push assistant message but NOT the tool_result — that comes after approval
      appendToHistory({ role: "assistant", content: response.content });
    },
    [updateBlocks, buildToolContext, continueLoop, appendToHistory, endTurnOrContinue],
  );

  processResponseRef.current = processResponse;

  // ── Run the agentic loop ────────────────────────────────────────────

  const runLoop = useCallback(async () => {
    try {
      const response = await callClaude();
      await processResponse(response);
    } catch (err) {
      console.error("Analyst agent error:", err);
      // Key/auth errors are already surfaced via keyError + needsKey — don't
      // duplicate them as chat blocks that look like Claude is speaking.
      if (!needsKey && !keyError) {
        updateBlocks((prev) => [
          ...prev,
          { kind: "error" as const, content: err instanceof Error ? err.message : String(err) },
        ]);
      }
    }
  }, [callClaude, processResponse, updateBlocks, needsKey, keyError]);

  // ── Queue drain effect ──────────────────────────────────────────────
  // Replaces manual drainQueue() calls. Fires whenever the reducer state
  // settles to: not processing, no pending tool, queue non-empty.

  const drainingRef = useRef(false);

  useEffect(() => {
    if (loop.processing || loop.pending || loop.queue.length === 0) return;
    if (drainingRef.current) return; // async drain already in flight

    drainingRef.current = true;
    const items = [...loop.queue];
    dispatchLoop({ type: "DRAIN_START" });

    (async () => {
      for (const text of items) {
        questionRef.current = text;
        followUpsRef.current = 0;
        questionStartRef.current = blocksRef.current.length;
        updateBlocks((prev) => [...prev, { kind: "user", content: text }]);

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

        // Tool needs approval — stop draining, let the pending state take over
        if (loopRef.current.pending != null) break;
      }

      drainingRef.current = false;
      // If processResponse set pending, reducer already transitioned to
      // { processing: false, pending: {...} }. Otherwise mark done:
      if (!loopRef.current.pending) {
        dispatchLoop({ type: "DRAIN_DONE" });
      }
      // If new items arrived during processing, the reducer state change from
      // drain_done will re-trigger this effect automatically.
    })();
  }, [loop.processing, loop.pending, loop.queue, runLoop, updateBlocks, appendToHistory]);

  const cancelPending = useCallback(() => {
    const p = loopRef.current.pending;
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

    dispatchLoop({ type: "CANCEL_PENDING" });
  }, [updateBlocks, appendToHistory]);

  const ensureAiKeyAvailable = useCallback(async (): Promise<boolean> => {
    if (apiKeyRef.current || serverHasKeyRef.current) return true;

    try {
      const resp = await fetch("/api/advisor-status");
      if (resp.ok) {
        const data = (await resp.json()) as { keyConfigured?: boolean };
        serverHasKeyRef.current = !!data.keyConfigured;
        if (serverHasKeyRef.current) return true;
      }
    } catch {
      // status check failed — fall through to key prompt
    }

    const message = "No Anthropic API key configured. Set ANTHROPIC_API_KEY or provide x-anthropic-key.";
    setNeedsKey("setup");
    setKeyError(message);
    reportAiError(message);
    return false;
  }, []);

  const send = useCallback(
    async (text: string) => {
      if (!(await ensureAiKeyAvailable())) return;
      // If waiting for tool approval, cancel it first
      if (loopRef.current.pending) cancelPending();
      dispatchLoop({ type: "ENQUEUE", text });
      // Drain effect handles the rest — no manual drainQueue() needed.
    },
    [cancelPending, ensureAiKeyAvailable],
  );

  // ── Tool approval (gated tools) ─────────────────────────────────────

  const approveTool = useCallback(async () => {
    const p = loopRef.current.pending;
    if (!p) return;

    const handler = getHandler(p.toolName);
    if (!handler || handler.type !== "gated") return;

    dispatchLoop({ type: "RESOLVE_PENDING" });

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

    dispatchLoop({ type: "DRAIN_DONE" });
    // Drain effect will auto-pick up any queued items.
  }, [continueLoop, updateBlocks, buildToolContext, appendToHistory]);

  // ── Figure voting (vote tools) ──────────────────────────────────────

  const feedbackPlot = useCallback(
    async (vote: "up" | "down") => {
      const p = loopRef.current.pending;
      if (!p) return;

      const handler = getHandler(p.toolName);
      if (!handler || handler.type !== "vote") return;

      dispatchLoop({ type: "RESOLVE_PENDING" });

      if (handler.vizTracking === "viz") sqlSinceVizRef.current = 0;

      const ctx = buildToolContext();
      let toolResult: ToolOutput;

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

      dispatchLoop({ type: "DRAIN_DONE" });
    },
    [continueLoop, updateBlocks, buildToolContext, appendToHistory],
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

  const [apiKeyMasked, setApiKeyMasked] = useState<string | null>(null);

  const setApiKey = useCallback(
    (key: string) => {
      apiKeyRef.current = key;
      setSharedAiApiKey(key);
      setApiKeyMasked(key.slice(0, 7) + "…" + key.slice(-4));
      setKeyError(null);
      setNeedsKey(null);
      clearAiError();

      if (messagesRef.current.length > 0) {
        dispatchLoop({ type: "DRAIN_START" });
        runLoop().then(() => {
          dispatchLoop({ type: "DRAIN_DONE" });
        });
      }
    },
    [runLoop],
  );

  const clearApiKey = useCallback(() => {
    apiKeyRef.current = "";
    clearSharedAiApiKey();
    setApiKeyMasked(null);
    setKeyError(null);
    setNeedsKey("setup");
    clearAiError();
  }, []);

  return {
    blocks,
    pending: loop.pending,
    processing: loop.processing,
    needsKey,
    keyError,
    model,
    modelOptions: AGENT_MODEL_OPTIONS,
    apiKeyMasked,
    serverHasKey: serverHasKeyRef.current,
    send,
    approveTool,
    feedbackPlot,
    plotAction,
    reRenderPlot,
    setApiKey,
    setModel,
    clearApiKey,
    testPlot,
  };
}
