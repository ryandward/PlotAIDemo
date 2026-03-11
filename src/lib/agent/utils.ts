import type { ApiMessage, ApiContentBlock, ApiTextContent, ApiToolUseContent } from "./types";

// ── FIFO limits ──────────────────────────────────────────────────────

export const MAX_HISTORY = 30; // messages (user + assistant pairs)
export const MAX_NOTES = 12; // agent findings — oldest evicted first
export const MAX_QUERY_LOG = 20; // auto-summaries of SQL results

/** Trim history from the front, keeping the last MAX_HISTORY messages.
 *  Drops orphaned tool_result blocks (no matching tool_use) AND
 *  orphaned tool_use blocks (no matching tool_result).
 *  Inserts a "[trimmed]" marker so Claude knows context was lost. */
export function trimHistory(history: ApiMessage[]): ApiMessage[] {
  if (history.length <= MAX_HISTORY) return history;
  const trimmed = history.slice(-MAX_HISTORY);
  // Ensure first message is a user message (API requires user-first)
  const firstUserIdx = trimmed.findIndex((m) => m.role === "user");
  const clean = firstUserIdx > 0 ? trimmed.slice(firstUserIdx) : trimmed;

  return sanitizeToolPairs(clean);
}

/** Remove unpaired tool_use/tool_result from a message list and prepend a trim marker.
 *  Enforces API adjacency constraint: each tool_result must reference a tool_use
 *  in the IMMEDIATELY PRECEDING assistant message. Iterates until stable. */
export function sanitizeToolPairs(messages: ApiMessage[]): ApiMessage[] {
  let msgs = [...messages];
  let changed = true;

  // Iterate until no more changes (dropping one orphan can create another)
  while (changed) {
    changed = false;
    const result: ApiMessage[] = [];

    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i];

      // Check user messages with tool_results for adjacency
      if (msg.role === "user" && Array.isArray(msg.content)) {
        const blocks = msg.content as Array<{ type: string; tool_use_id?: string }>;
        const toolResults = blocks.filter((b) => b.type === "tool_result");

        if (toolResults.length > 0) {
          // The immediately preceding message must be an assistant with matching tool_use IDs
          const prev = result[result.length - 1];
          const prevToolUseIds = new Set<string>();
          if (prev?.role === "assistant" && Array.isArray(prev.content)) {
            for (const b of prev.content as ApiContentBlock[]) {
              if (b.type === "tool_use") prevToolUseIds.add(b.id);
            }
          }

          const validResults = toolResults.filter((b) => prevToolUseIds.has(b.tool_use_id!));

          if (validResults.length === 0) {
            // All tool_results are orphaned — drop entire message or keep non-tool_result parts
            const otherBlocks = blocks.filter((b) => b.type !== "tool_result");
            if (otherBlocks.length > 0) {
              result.push({ role: "user", content: otherBlocks as ApiMessage["content"] });
            }
            changed = true;
            continue;
          } else if (validResults.length < toolResults.length) {
            // Some orphaned — keep only valid ones plus non-tool_result blocks
            const kept = blocks.filter((b) => b.type !== "tool_result" || prevToolUseIds.has(b.tool_use_id!));
            result.push({ role: "user", content: kept as ApiMessage["content"] });
            changed = true;
            continue;
          }
        }
      }

      // Check assistant messages with tool_use — the NEXT message must have matching tool_results
      if (msg.role === "assistant" && Array.isArray(msg.content)) {
        const blocks = msg.content as ApiContentBlock[];
        const toolUses = blocks.filter((b): b is ApiToolUseContent => b.type === "tool_use");

        if (toolUses.length > 0) {
          // Peek at next message — does it have the matching tool_results?
          const next = msgs[i + 1];
          const nextResultIds = new Set<string>();
          if (next?.role === "user" && Array.isArray(next.content)) {
            for (const b of next.content as Array<{ type: string; tool_use_id?: string }>) {
              if (b.type === "tool_result") nextResultIds.add(b.tool_use_id!);
            }
          }

          const unpaired = toolUses.filter((b) => !nextResultIds.has(b.id));
          if (unpaired.length > 0) {
            // Strip unpaired tool_use blocks, keep text
            const kept = blocks.filter((b) =>
              b.type !== "tool_use" || nextResultIds.has((b as ApiToolUseContent).id),
            );
            if (kept.length > 0) {
              result.push({ role: "assistant", content: kept });
            }
            changed = true;
            continue;
          }
        }
      }

      result.push(msg);
    }

    // Merge consecutive same-role messages (only text content — tool blocks already validated)
    const merged: ApiMessage[] = [];
    for (const msg of result) {
      const prev = merged[merged.length - 1];
      if (prev && prev.role === msg.role) {
        const toText = (c: ApiMessage["content"]): string =>
          typeof c === "string"
            ? c
            : (c as ApiContentBlock[]).filter((b) => b.type === "text").map((b) => (b as ApiTextContent).text).join("\n");
        // Only merge if neither has tool blocks
        const prevHasTools = Array.isArray(prev.content) && (prev.content as ApiContentBlock[]).some((b) => b.type === "tool_use" || (b as { type: string }).type === "tool_result");
        const curHasTools = Array.isArray(msg.content) && (msg.content as ApiContentBlock[]).some((b) => b.type === "tool_use" || (b as { type: string }).type === "tool_result");
        if (!prevHasTools && !curHasTools) {
          prev.content = toText(prev.content) + "\n" + toText(msg.content);
        } else {
          merged.push(msg); // Can't safely merge tool messages
        }
      } else {
        merged.push(msg);
      }
    }

    msgs = merged;
  }

  // Ensure first message is user role
  const firstUser = msgs.findIndex((m) => m.role === "user");
  const final = firstUser > 0 ? msgs.slice(firstUser) : msgs;

  // Prepend trim marker — but never let the array end with an assistant message
  // (Opus does not support assistant prefill)
  const marker: ApiMessage = { role: "user", content: "[Earlier conversation trimmed to save context. Your notes still have key findings.]" };
  if (final.length === 0) return [marker];
  if (final[0].role === "user") return [marker, ...final];
  // final starts with assistant — need a bridge
  return [marker, ...final];
}

/** Cap notes, evicting oldest. */
export function trimNotes(notes: string[]): string[] {
  return notes.length > MAX_NOTES ? notes.slice(-MAX_NOTES) : notes;
}

/** Cap query log, evicting oldest. */
export function trimQueryLog(log: string[]): string[] {
  return log.length > MAX_QUERY_LOG ? log.slice(-MAX_QUERY_LOG) : log;
}

/** Compact summary of a SQL result for the query log. */
export function summarizeQueryResult(
  reasoning: string,
  rows: Record<string, unknown>[],
): string {
  const n = rows.length;
  const cols = n > 0 ? Object.keys(rows[0]) : [];

  const formatVal = (v: unknown): string => {
    if (v == null) return "null";
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : (v as number).toFixed(2);
    const s = String(v);
    return s.length > 25 ? s.slice(0, 25) + "…" : s;
  };

  const formatRow = (r: Record<string, unknown>): string =>
    cols.slice(0, 5).map((c) => `${c}=${formatVal(r[c])}`).join(", ") +
    (cols.length > 5 ? ` (+${cols.length - 5} cols)` : "");

  let preview: string;
  if (n === 0) {
    preview = "(empty)";
  } else if (n <= 5) {
    preview = rows.map(formatRow).join(" | ");
  } else {
    preview = rows.slice(0, 2).map(formatRow).join(" | ") + ` … (+${n - 2} rows)`;
  }

  return `${reasoning} → ${n} rows [${cols.join(", ")}]: ${preview}`;
}

/** Parse an API error response into a user-friendly message. */
export function friendlyApiError(status: number, body: string): string {
  // Try to extract the message from Anthropic's JSON error format
  try {
    const parsed = JSON.parse(body);
    const msg: string = parsed?.error?.message ?? "";
    const type: string = parsed?.error?.type ?? "";

    if (msg.includes("credit balance") || msg.includes("billing"))
      return "The advisor is temporarily unavailable (API billing issue). Please check your Anthropic account.";
    if (type === "authentication_error")
      return "The advisor can't connect — API key is invalid or missing.";
    if (type === "rate_limit_error" || status === 429)
      return "The advisor is being rate-limited. Please wait a moment and try again.";
    if (type === "overloaded_error" || status === 529)
      return "The advisor is temporarily overloaded. Please try again in a few seconds.";
    if (msg) return `Advisor error: ${msg}`;
  } catch {
    // Not JSON — fall through
  }

  if (status === 401) return "The advisor can't connect — API key is invalid or missing.";
  if (status === 429) return "The advisor is being rate-limited. Please wait a moment and try again.";
  if (status >= 500) return "The advisor service is temporarily down. Please try again shortly.";
  return `Advisor error (${status}): ${body.slice(0, 200)}`;
}
