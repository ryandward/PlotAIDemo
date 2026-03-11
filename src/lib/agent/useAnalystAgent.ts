/**
 * Analyst agent — agentic loop with tool use for SQL exploration.
 *
 * Claude acts as a brilliant postdoc who can query the DuckDB database
 * directly. Each tool call pauses for user approval ("Run" button),
 * then the result is fed back and Claude may chain more queries.
 */

import { useRef, useState, useCallback } from "react";
import { query as dbQuery } from "../db";

import type {
  AdvisorBlock,
  SqlBlock,
  HeatmapBlock,
  PlotBlock,
  PendingToolCall,
  ApiTextContent,
  ApiToolUseContent,
  ApiContentBlock,
  ApiMessage,
  ApiResponse,
} from "./types";

import { ALL_TOOLS } from "./tools";
import { buildSystemPrompt, ILLUSTRATOR_PROMPT } from "./prompts";
import { trimHistory, trimNotes, trimQueryLog, summarizeQueryResult, sanitizeToolPairs, friendlyApiError } from "./utils";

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
  const sqlSinceVizRef = useRef(0); // queries since last figure/heatmap
  const sqlCacheRef = useRef<Map<string, string>>(new Map()); // normalized SQL → result JSON

  // Keep blocksRef in sync so async code sees latest value
  const updateBlocks = useCallback((updater: (prev: AdvisorBlock[]) => AdvisorBlock[]) => {
    setBlocks((prev) => {
      const next = updater(prev);
      blocksRef.current = next;
      return next;
    });
  }, []);

  /** Call the Claude API with streaming — text tokens appear in the UI in real time. */
  const callClaude = useCallback(
    async (messages: ApiMessage[], retries = 0): Promise<ApiResponse> => {
      // Opus does not support assistant prefill — ensure messages end with user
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
      } catch (networkErr) {
        if (retries < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (retries + 1)));
          return callClaude(messages, retries + 1);
        }
        throw new Error("The advisor couldn't connect — check your network and try again.");
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && retries < 2) {
          const retryAfter = res.headers.get("retry-after");
          const wait = retryAfter ? parseInt(retryAfter, 10) * 1000 : (res.status >= 500 ? 5000 : 15000);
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
          } catch { /* not JSON */ }
        }

        throw new Error(friendlyApiError(res.status, errText));
      }

      // ── Parse SSE stream ──────────────────────────────────────────────
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = "";
      const contentBlocks: ApiContentBlock[] = [];
      const toolJsonBuffers = new Map<number, string>();
      let stopReason = "end_turn";

      // Batched text streaming — one React update per animation frame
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
            try { evt = JSON.parse(line.slice(6)); } catch { continue; }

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
                // Finalize tool input JSON
                const json = toolJsonBuffers.get(evt.index);
                if (json != null) {
                  try { (contentBlocks[evt.index] as ApiToolUseContent).input = JSON.parse(json); }
                  catch { /* bad JSON */ }
                  toolJsonBuffers.delete(evt.index);
                }
                // Final text flush
                if (hasStreamingBlock && contentBlocks[evt.index]?.type === "text") {
                  if (flushRaf) { cancelAnimationFrame(flushRaf); flushRaf = 0; }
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
        if (flushRaf) { cancelAnimationFrame(flushRaf); flushText(); }
      }

      return { content: contentBlocks, stop_reason: stopReason };
    },
    [updateBlocks],
  );

  /** Call the illustrator agent (stateless, one-shot). */
  const callIllustrator = useCallback(
    async (data: Record<string, unknown>[], description: string): Promise<{ rejected: boolean; reason?: string; code?: string }> => {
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
          messages: [{
            role: "user",
            content: `Data frame (${data.length} rows, columns: ${cols.join(", ")}):\n\`\`\`json\n${dataJson}\n\`\`\`\n\nFigure request: ${description}`,
          }],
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

  /** Process a Claude response: handle tool_use. Text is already streamed by callClaude. */
  const processResponse = useCallback(
    async (response: ApiResponse): Promise<void> => {
      // Check for tool use
      const toolUse = response.content.find(
        (b): b is ApiToolUseContent => b.type === "tool_use",
      );

      if (response.stop_reason === "max_tokens") {
        updateBlocks((prev) => [...prev, { kind: "text", content: "(Response was cut short — continuing...)" }]);
      }

      if (!toolUse || response.stop_reason !== "tool_use") {
        // No tool_use: conversation turn complete.
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return;
      }

      // ── write_note: instant, no approval ──
      if (toolUse.name === "write_note") {
        const note = (toolUse.input as { note: string }).note;
        notesRef.current = trimNotes([...notesRef.current, note]);
        updateBlocks((prev) => [...prev, { kind: "note", content: note }]);

        // Send tool_result and continue
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "Note saved." }],
          },
        ]);
        const next = await callClaude(historyRef.current);
        await processResponse(next);
        return;
      }

      // ── request_figure: approval-gated, delegates to illustrator ──
      if (toolUse.name === "request_figure") {
        const input = toolUse.input as { sql: string; description: string };
        updateBlocks((prev) => [...prev, {
          kind: "plot",
          toolUseId: toolUse.id,
          title: input.description,
          sql: input.sql,
          status: "pending",
        }]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.description,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return; // Stop — wait for user approval
      }

      // ── read_notes: instant, no approval ──
      if (toolUse.name === "read_notes") {
        const notesText = notesRef.current.length > 0
          ? notesRef.current.map((n, i) => `${i + 1}. ${n}`).join("\n")
          : "(No notes yet.)";

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: notesText }],
          },
        ]);
        const next = await callClaude(historyRef.current);
        await processResponse(next);
        return;
      }

      // ── run_sql: requires approval (unless duplicate → hard reject) ──
      if (toolUse.name === "run_sql") {
        const input = toolUse.input as { sql: string; reasoning: string };
        const cacheKey = input.sql.replace(/\s+/g, " ").trim().toUpperCase();
        const cached = sqlCacheRef.current.get(cacheKey);

        if (cached) {
          // Duplicate query — don't burn an API call. Hard-reject via tool error.
          updateBlocks((prev) => [...prev, {
            kind: "sql" as const,
            toolUseId: toolUse.id,
            reasoning: `(duplicate — blocked) ${input.reasoning}`,
            sql: input.sql,
            status: "error" as const,
            error: "Blocked: duplicate query",
          }]);

          historyRef.current = trimHistory([
            ...historyRef.current,
            { role: "assistant", content: response.content },
            {
              role: "user",
              content: [{
                type: "tool_result",
                tool_use_id: toolUse.id,
                is_error: true,
                content: "BLOCKED: You already ran this exact query. The result is in your notes. Do NOT re-run it. Ask a NEW question or use read_notes to review what you already know.",
              }],
            },
          ]);
          // Still need one API call to let the model recover, but the error framing
          // strongly discourages another duplicate
          const next = await callClaude(historyRef.current);
          await processResponse(next);
          return;
        }

        const sqlBlock: SqlBlock = {
          kind: "sql",
          toolUseId: toolUse.id,
          reasoning: input.reasoning,
          sql: input.sql,
          status: "pending",
        };

        updateBlocks((prev) => [...prev, sqlBlock]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.reasoning,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return; // Stop — user must approve
      }

      // ── show_heatmap: requires approval ──
      if (toolUse.name === "show_heatmap") {
        const input = toolUse.input as { sql: string; title: string; reasoning: string };
        const hmBlock: HeatmapBlock = {
          kind: "heatmap",
          toolUseId: toolUse.id,
          title: input.title,
          reasoning: input.reasoning,
          sql: input.sql,
          status: "pending",
        };

        updateBlocks((prev) => [...prev, hmBlock]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.reasoning,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return; // Stop — user must approve
      }
    },
    [updateBlocks],
  );

  /** Run the agentic loop for a set of messages. */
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

  /** Drain the queue. */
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

      // If a tool_use paused us, stop draining until approveTool resolves it
      if (pendingRef.current != null) break;
    }

    processingRef.current = false;
    setProcessing(false);
  }, [runLoop, updateBlocks]);

  /** Cancel a pending tool call — user moved on. */
  const cancelPending = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;

    // Mark the pending block as cancelled (could be sql or heatmap)
    updateBlocks((prev) =>
      prev.map((b) =>
        (b.kind === "sql" || b.kind === "heatmap") && b.toolUseId === p.toolUseId
          ? { ...b, status: "error" as const, error: "Skipped — user changed parameters" }
          : b,
      ),
    );

    // Send a tool_result so Claude's history stays valid
    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user" as const,
        content: [{
          type: "tool_result" as const,
          tool_use_id: p.toolUseId,
          content: "Query cancelled — user changed parameters. Respond to their new data instead.",
        }],
      },
    ]);

    pendingRef.current = null;
    setPending(null);
  }, [updateBlocks]);

  /** Send a user message. Cancels stale pending queries if needed. */
  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);

      // If a query is waiting for approval but user moved on, cancel it
      if (pendingRef.current && !processingRef.current) {
        cancelPending();
        drainQueue();
        return;
      }

      if (!processingRef.current && !pendingRef.current) {
        drainQueue();
      }
    },
    [drainQueue],
  );

  /** User approved the pending tool call — execute SQL and continue. */
  const approveTool = useCallback(async () => {
    const p = pendingRef.current;
    if (!p) return;

    // Determine if this is a heatmap or sql block
    const isHeatmap = blocksRef.current.some(
      (b) => b.kind === "heatmap" && b.toolUseId === p.toolUseId,
    );

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;

    // Update the block to "running"
    const blockKind = isHeatmap ? "heatmap" : "sql";
    updateBlocks((prev) =>
      prev.map((b) =>
        b.kind === blockKind && b.toolUseId === p.toolUseId ? { ...b, status: "running" as const } : b,
      ),
    );

    let toolResultContent: string;

    try {
      const rows = await dbQuery(p.sql);

      if (isHeatmap) {
        // Parse rows into heatmap data: { label, values: { col: num } }
        const numericCols = rows.length > 0
          ? Object.keys(rows[0]).filter((k) => k !== "label" && typeof rows[0][k] === "number")
          : [];
        const hmData = rows.map((row) => ({
          label: String(row.label ?? ""),
          values: Object.fromEntries(numericCols.map((c) => [c, Number(row[c]) || 0])),
        }));
        toolResultContent = `Heatmap rendered: ${hmData.length} rows × ${numericCols.length} columns`;

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "heatmap" && b.toolUseId === p.toolUseId
              ? { ...b, status: "done" as const, data: hmData, columns: numericCols }
              : b,
          ),
        );
      } else {
        const resultJson = JSON.stringify(rows, null, 2);
        toolResultContent = resultJson;

        // Cache the result for duplicate detection
        const cacheKey = p.sql.replace(/\s+/g, " ").trim().toUpperCase();
        sqlCacheRef.current.set(cacheKey, resultJson);

        // Auto-save compact summary to query log (survives history trims)
        queryLogRef.current = trimQueryLog([
          ...queryLogRef.current,
          summarizeQueryResult(p.reasoning, rows as Record<string, unknown>[]),
        ]);

        // Auto-save schema exploration queries as notes so they survive history trims
        const sqlUp = p.sql.toUpperCase().replace(/\s+/g, " ").trim();
        if (/\bDESCRIBE\b|INFORMATION_SCHEMA|\bLIMIT\s+[1-5]\b/.test(sqlUp) && rows.length <= 20) {
          const cols = rows.length > 0 ? Object.keys(rows[0]).join(", ") : "(empty)";
          const tableName = sqlUp.match(/(?:FROM|DESCRIBE)\s+(\w+)/i)?.[1] ?? "unknown";
          const autoNote = `Schema: ${tableName} — columns: ${cols} (${rows.length} sample rows)`;
          if (!notesRef.current.some((n) => n.includes(`Schema: ${tableName}`))) {
            notesRef.current = trimNotes([...notesRef.current, autoNote]);
          }
        }

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "sql" && b.toolUseId === p.toolUseId
              ? { ...b, status: "done" as const, result: resultJson }
              : b,
          ),
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toolResultContent = `SQL error: ${errMsg}`;

      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === blockKind && b.toolUseId === p.toolUseId
            ? { ...b, status: "error" as const, error: errMsg }
            : b,
        ),
      );
    }

    // Track queries since last visualization
    if (isHeatmap) {
      sqlSinceVizRef.current = 0;
    } else {
      sqlSinceVizRef.current++;
    }

    // Send tool_result back to Claude
    const toolResultMsg: ApiMessage = {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: p.toolUseId,
          content: toolResultContent,
        },
      ],
    };
    historyRef.current = trimHistory([...historyRef.current, toolResultMsg]);

    // Continue the loop — Claude may chain another tool call
    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);
    } catch (err) {
      console.error("Analyst agent error after tool:", err);
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }

    processingRef.current = false;
    setProcessing(false);

    // Drain any queued messages
    drainQueue();
  }, [callClaude, processResponse, updateBlocks, drainQueue]);

  /** Figure approval: run SQL → call illustrator → render (or handle rejection). */
  const feedbackPlot = useCallback(async (vote: "up" | "down") => {
    const p = pendingRef.current;
    if (!p) return;

    const plotBlock = blocksRef.current.find(
      (b): b is PlotBlock =>
        b.kind === "plot" && b.toolUseId === p.toolUseId,
    );

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;
    sqlSinceVizRef.current = 0; // figure attempted — reset counter

    let feedback: string;

    if (vote === "up" && plotBlock) {
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "plot" && b.toolUseId === p.toolUseId
            ? { ...b, status: "rendering" as const, feedback: vote }
            : b,
        ),
      );

      try {
        // Step 1: Run SQL to get data
        const rows = await dbQuery(plotBlock.sql);

        // Step 2: Call illustrator agent
        const illustratorResult = await callIllustrator(
          rows as Record<string, unknown>[],
          plotBlock.title, // title holds the biologist's description
        );

        // Step 3: Handle illustrator rejection (tool_result NOT yet sent)
        if (illustratorResult.rejected) {
          updateBlocks((prev) =>
            prev.map((b) =>
              b.kind === "plot" && b.toolUseId === p.toolUseId
                ? { ...b, status: "error" as const, error: `Illustrator rejected: ${illustratorResult.reason}` }
                : b,
            ),
          );
          feedback = `Illustrator REJECTED your figure request: ${illustratorResult.reason}. This observation belongs in a note or show_heatmap, not a complex figure. Move on to deeper analysis.`;
          // Falls through to common tool_result section below
        } else {
          // ── Review + render flow (sends its own tool_result, returns early) ──
          let code = illustratorResult.code!;

          // Step 4: Biologist reviews the illustrator's code
          const reviewMessages: ApiMessage[] = [
            ...historyRef.current,
            {
              role: "user",
              content: [{
                type: "tool_result",
                tool_use_id: p.toolUseId,
                content: `Illustrator proposed this R code for your figure request "${plotBlock.title}":\n\`\`\`r\n${code}\n\`\`\`\nReview: does this capture the biological pattern you wanted? Start your reply with RENDER if it looks right, or REVISE: [what's wrong and what to change] if the illustrator missed the point.`,
              }],
            },
          ];
          const reviewResponse = await callClaude(reviewMessages);
          const reviewText = reviewResponse.content
            .filter((b): b is ApiTextContent => b.type === "text")
            .map((b) => b.text)
            .join("\n")
            .trim();

          // reviewText already streamed to UI by callClaude

          // Step 5: If biologist wants revision, give illustrator one more shot
          const reviseMatch = reviewText.match(/REVISE:\s*([\s\S]*)/i);
          if (reviseMatch) {
            const revisionNotes = reviseMatch[1].trim();
            try {
              const revised = await callIllustrator(
                rows as Record<string, unknown>[],
                `${plotBlock.title}\n\nBiologist revision notes: ${revisionNotes}`,
              );
              if (!revised.rejected && revised.code) {
                code = revised.code;
              }
            } catch {
              // Revision failed — proceed with original code
            }
          }

          // Save biologist review to history (tool_result already sent via reviewMessages)
          historyRef.current = trimHistory([
            ...historyRef.current,
            {
              role: "user",
              content: [{
                type: "tool_result",
                tool_use_id: p.toolUseId,
                content: `Illustrator code reviewed.`,
              }],
            },
            { role: "assistant", content: reviewResponse.content },
          ]);

          // Step 6: Render — stash data + code so the plot can be re-rendered at any size
          const plotData = rows as Record<string, unknown>[];
          updateBlocks((prev) =>
            prev.map((b) =>
              b.kind === "plot" && b.toolUseId === p.toolUseId
                ? { ...b, code, data: plotData }
                : b,
            ),
          );

          let renderMsg: string;
          try {
            const { renderGgplot } = await import("../webr");
            const imageUrl = await renderGgplot(rows, code);
            updateBlocks((prev) =>
              prev.map((b) =>
                b.kind === "plot" && b.toolUseId === p.toolUseId
                  ? { ...b, status: "done" as const, imageUrl }
                  : b,
              ),
            );
            renderMsg = "Figure rendered successfully. Move on to a NEW biological question.";
          } catch (renderErr) {
            const errMsg = renderErr instanceof Error ? renderErr.message : String(renderErr);
            updateBlocks((prev) =>
              prev.map((b) =>
                b.kind === "plot" && b.toolUseId === p.toolUseId
                  ? { ...b, status: "error" as const, error: errMsg }
                  : b,
              ),
            );
            renderMsg = `Figure failed to render: ${errMsg}. Move on — do not retry.`;
          }

          // Send render result as plain user message (tool_result already consumed by review)
          historyRef.current = trimHistory([
            ...historyRef.current,
            { role: "user", content: renderMsg },
          ]);

          try {
            const next = await callClaude(historyRef.current);
            await processResponse(next);
          } catch (err) {
            console.error("Analyst agent error after figure:", err);
            updateBlocks((prev) => [
              ...prev,
              { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
            ]);
          }

          processingRef.current = false;
          setProcessing(false);
          drainQueue();
          return; // Review flow handled everything — skip common section
        }
      } catch (err) {
        // Pre-review errors (SQL, illustrator call) — tool_result not yet sent
        const errMsg = err instanceof Error ? err.message : String(err);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === p.toolUseId
              ? { ...b, status: "error" as const, error: errMsg }
              : b,
          ),
        );
        feedback = `Figure failed: ${errMsg}. Move on to a new question — do not retry this figure.`;
      }
    } else {
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "plot" && b.toolUseId === p.toolUseId
            ? { ...b, status: "done" as const, feedback: vote }
            : b,
        ),
      );
      feedback = "User skipped this figure request. Do NOT revise or retry. Move on to a completely new biological question.";
    }

    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: p.toolUseId, content: feedback }],
      },
    ]);

    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);
    } catch (err) {
      console.error("Analyst agent error after plot feedback:", err);
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }

    processingRef.current = false;
    setProcessing(false);
    drainQueue();
  }, [callClaude, callIllustrator, processResponse, updateBlocks, drainQueue]);

  /** Post-render plot actions. */
  const plotAction = useCallback((toolUseId: string, action: "retry" | "different" | "reject" | "keep_going") => {
    const messages: Record<string, string> = {
      retry: "The last figure had rendering issues or looked wrong. Try the SAME biological question again with request_figure — same data, but the illustrator should try cleaner R code.",
      different: "The last figure didn't tell the story well. Try a DIFFERENT visualization strategy for the same biological question — different plot type, different faceting, different angle on the same data.",
      reject: "Colleague REJECTED the last rendered figure after reviewing it. It does not belong in the paper. Do NOT revise it or attempt a similar visualization. Pivot to a completely new biological question you haven't explored yet.",
      keep_going: "That figure was great — it belongs in the paper. Now build on what it revealed. What's the next biological question that follows from this finding?",
    };

    if (action === "reject" || action === "keep_going") {
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "plot" && b.toolUseId === toolUseId
            ? { ...b, feedback: action === "reject" ? "down" as const : "up" as const }
            : b,
        ),
      );
    }

    send(messages[action]);
  }, [updateBlocks, send]);

  /** Re-render a completed plot at a new pixel size (RStudio-style resize). */
  const reRenderPlot = useCallback(async (toolUseId: string, width: number, height: number): Promise<void> => {
    const block = blocksRef.current.find(
      (b): b is import("./types").PlotBlock => b.kind === "plot" && b.toolUseId === toolUseId,
    );
    if (!block?.data || !block?.code) return;

    try {
      const { renderGgplot } = await import("../webr");
      const imageUrl = await renderGgplot(block.data, block.code, undefined, width, height);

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
  }, [updateBlocks]);

  const setApiKey = useCallback((key: string) => {
    apiKeyRef.current = key;
    setNeedsKey(false);

    // Clear queued messages — they're already in history from the failed attempt
    queueRef.current = [];

    if (historyRef.current.length > 0) {
      processingRef.current = true;
      setProcessing(true);
      runLoop(historyRef.current).then(() => {
        processingRef.current = false;
        setProcessing(false);
      });
    }
  }, [runLoop]);

  return { blocks, pending, processing, needsKey, send, approveTool, feedbackPlot, plotAction, reRenderPlot, setApiKey };
}
