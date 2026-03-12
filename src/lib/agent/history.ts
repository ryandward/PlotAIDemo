/**
 * HistoryManager — single point of control for the Anthropic message history.
 *
 * The Anthropic API is a strict state machine:
 *   - Messages must alternate user / assistant
 *   - Every tool_use in an assistant message must have a matching tool_result
 *     in the IMMEDIATELY FOLLOWING user message
 *   - First message must be user role
 *
 * This class owns the message array, validates on every read, auto-fixes
 * orphans, and logs a human-readable timeline when issues are found.
 */

import type {
  ApiMessage,
  ApiContentBlock,
  ApiTextContent,
  ApiToolUseContent,
  ApiToolResultContent,
} from "./types";

const MAX_MESSAGES = 30;
const MAX_TOOL_RESULT_CHARS = 12_000; // ~3K tokens — keeps context budget reasonable
const TRIM_MARKER = "[Earlier conversation trimmed to save context. Your notes still have key findings.]";

// ── Issue types ─────────────────────────────────────────────────────

export type HistoryIssue =
  | { type: "orphaned_tool_use"; toolUseId: string; toolName: string; index: number }
  | { type: "orphaned_tool_result"; toolUseId: string; index: number }
  | { type: "consecutive_roles"; role: string; indices: [number, number] }
  | { type: "missing_user_start" }
  | { type: "trailing_assistant" };

// ── Timeline entry (human-readable log) ─────────────────────────────

interface TimelineEntry {
  index: number;
  role: "user" | "assistant";
  summary: string;
}

// ── The manager ─────────────────────────────────────────────────────

export class HistoryManager {
  private messages: ApiMessage[] = [];

  get length(): number {
    return this.messages.length;
  }

  /** Raw access (read-only intent — use getMessages() for API calls). */
  get raw(): readonly ApiMessage[] {
    return this.messages;
  }

  /** Replace the entire history (e.g. after external sanitization). */
  replace(msgs: ApiMessage[]): void {
    this.messages = [...msgs];
  }

  /** Append an assistant response. */
  pushAssistant(content: ApiContentBlock[]): void {
    this.messages.push({ role: "assistant", content });
  }

  /** Append a user text message. */
  pushUser(text: string): void {
    this.messages.push({ role: "user", content: text });
  }

  /** Append a tool_result for a specific tool_use. Truncates oversized content. */
  pushToolResult(toolUseId: string, content: string, isError?: boolean): void {
    let truncated = content;
    if (content.length > MAX_TOOL_RESULT_CHARS) {
      truncated = content.slice(0, MAX_TOOL_RESULT_CHARS) +
        `\n\n[Truncated — ${content.length} chars total. Use write_note to save key findings.]`;
    }
    const block: ApiToolResultContent = {
      type: "tool_result",
      tool_use_id: toolUseId,
      content: truncated,
    };
    if (isError) block.is_error = true;
    this.messages.push({ role: "user", content: [block] });
  }

  /** Append an assistant response + its tool_result in one call (for auto-execute tools). */
  pushAssistantThenResult(
    assistantContent: ApiContentBlock[],
    toolUseId: string,
    resultContent: string,
    isError?: boolean,
  ): void {
    this.pushAssistant(assistantContent);
    this.pushToolResult(toolUseId, resultContent, isError);
  }

  // ── Validation ──────────────────────────────────────────────────────

  /** Scan the history and return all issues found. */
  validate(): HistoryIssue[] {
    const issues: HistoryIssue[] = [];
    const msgs = this.messages;

    if (msgs.length === 0) return issues;

    // First message must be user
    if (msgs[0].role !== "user") {
      issues.push({ type: "missing_user_start" });
    }

    // Trailing assistant (Opus doesn't support prefill)
    if (msgs[msgs.length - 1].role === "assistant") {
      issues.push({ type: "trailing_assistant" });
    }

    for (let i = 0; i < msgs.length; i++) {
      const msg = msgs[i];

      // Consecutive same-role
      if (i > 0 && msgs[i - 1].role === msg.role) {
        issues.push({ type: "consecutive_roles", role: msg.role, indices: [i - 1, i] });
      }

      // Assistant with tool_use — check next message has matching tool_result
      if (msg.role === "assistant" && Array.isArray(msg.content)) {
        const toolUses = (msg.content as ApiContentBlock[]).filter(
          (b): b is ApiToolUseContent => b.type === "tool_use",
        );

        if (toolUses.length > 0) {
          const next = msgs[i + 1];
          const nextResultIds = new Set<string>();
          if (next?.role === "user" && Array.isArray(next.content)) {
            for (const b of next.content as Array<{ type: string; tool_use_id?: string }>) {
              if (b.type === "tool_result" && b.tool_use_id) {
                nextResultIds.add(b.tool_use_id);
              }
            }
          }

          for (const tu of toolUses) {
            if (!nextResultIds.has(tu.id)) {
              issues.push({
                type: "orphaned_tool_use",
                toolUseId: tu.id,
                toolName: tu.name,
                index: i,
              });
            }
          }
        }
      }

      // User with tool_result — check previous message has matching tool_use
      if (msg.role === "user" && Array.isArray(msg.content)) {
        const toolResults = (msg.content as Array<{ type: string; tool_use_id?: string }>).filter(
          (b) => b.type === "tool_result",
        );

        if (toolResults.length > 0) {
          const prev = msgs[i - 1];
          const prevToolUseIds = new Set<string>();
          if (prev?.role === "assistant" && Array.isArray(prev.content)) {
            for (const b of prev.content as ApiContentBlock[]) {
              if (b.type === "tool_use") prevToolUseIds.add((b as ApiToolUseContent).id);
            }
          }

          for (const tr of toolResults) {
            if (tr.tool_use_id && !prevToolUseIds.has(tr.tool_use_id)) {
              issues.push({
                type: "orphaned_tool_result",
                toolUseId: tr.tool_use_id,
                index: i,
              });
            }
          }
        }
      }
    }

    return issues;
  }

  // ── Sanitization ────────────────────────────────────────────────────

  /**
   * Return a clean, API-ready message array.
   * - Trims to MAX_MESSAGES
   * - Injects synthetic tool_results for orphaned tool_use blocks
   * - Strips orphaned tool_result blocks
   * - Merges consecutive same-role text messages
   * - Ensures user-first ordering
   * - Logs issues to console
   */
  getMessages(): ApiMessage[] {
    let msgs = this.messages;

    // Trim from front if over limit
    if (msgs.length > MAX_MESSAGES) {
      msgs = msgs.slice(-MAX_MESSAGES);
      const firstUser = msgs.findIndex((m) => m.role === "user");
      if (firstUser > 0) msgs = msgs.slice(firstUser);
    }

    // Run fix passes until stable
    let changed = true;
    let passes = 0;
    while (changed && passes < 10) {
      changed = false;
      passes++;

      // Ensure user-first INSIDE the loop so orphans from slicing get fixed
      const firstUserIdx = msgs.findIndex((m) => m.role === "user");
      if (firstUserIdx > 0) {
        msgs = msgs.slice(firstUserIdx);
        changed = true;
      }

      const result: ApiMessage[] = [];

      for (let i = 0; i < msgs.length; i++) {
        const msg = msgs[i];

        // ── Fix orphaned tool_use: inject synthetic tool_result ──
        if (msg.role === "assistant" && Array.isArray(msg.content)) {
          const blocks = msg.content as ApiContentBlock[];
          const toolUses = blocks.filter(
            (b): b is ApiToolUseContent => b.type === "tool_use",
          );

          if (toolUses.length > 0) {
            const next = msgs[i + 1];
            const nextResultIds = new Set<string>();
            if (next?.role === "user" && Array.isArray(next.content)) {
              for (const b of next.content as Array<{ type: string; tool_use_id?: string }>) {
                if (b.type === "tool_result" && b.tool_use_id) nextResultIds.add(b.tool_use_id);
              }
            }

            const orphaned = toolUses.filter((tu) => !nextResultIds.has(tu.id));
            if (orphaned.length > 0) {
              // Keep the assistant message as-is
              result.push(msg);
              // Build synthetic tool_results for the missing ones
              const synthetics: ApiToolResultContent[] = orphaned.map((tu) => ({
                type: "tool_result" as const,
                tool_use_id: tu.id,
                content: "Tool execution was interrupted.",
                is_error: true,
              }));

              // If next message is a user with some tool_results, merge synthetics in
              if (next?.role === "user" && Array.isArray(next.content)) {
                const existingBlocks = next.content as Array<ApiToolResultContent>;
                msgs[i + 1] = { role: "user", content: [...existingBlocks, ...synthetics] };
              } else {
                // Inject a new user message with just the synthetics
                msgs.splice(i + 1, 0, { role: "user", content: synthetics });
              }

              console.warn(
                `[HistoryManager] Injected synthetic tool_result for: ${orphaned.map((t) => t.name).join(", ")}`,
              );
              changed = true;
              continue;
            }
          }
        }

        // ── Fix orphaned tool_result: strip blocks with no matching tool_use ──
        if (msg.role === "user" && Array.isArray(msg.content)) {
          const blocks = msg.content as Array<{ type: string; tool_use_id?: string }>;
          const toolResults = blocks.filter((b) => b.type === "tool_result");

          if (toolResults.length > 0) {
            const prev = result[result.length - 1];
            const prevToolUseIds = new Set<string>();
            if (prev?.role === "assistant" && Array.isArray(prev.content)) {
              for (const b of prev.content as ApiContentBlock[]) {
                if (b.type === "tool_use") prevToolUseIds.add((b as ApiToolUseContent).id);
              }
            }

            const orphanedResults = toolResults.filter(
              (b) => b.tool_use_id && !prevToolUseIds.has(b.tool_use_id),
            );

            if (orphanedResults.length > 0) {
              const kept = blocks.filter(
                (b) => b.type !== "tool_result" || (b.tool_use_id && prevToolUseIds.has(b.tool_use_id)),
              );
              if (kept.length > 0) {
                result.push({ role: "user", content: kept as ApiMessage["content"] });
              }
              console.warn(
                `[HistoryManager] Stripped ${orphanedResults.length} orphaned tool_result(s)`,
              );
              changed = true;
              continue;
            }
          }
        }

        result.push(msg);
      }

      // ── Merge consecutive same-role text messages ──
      const merged: ApiMessage[] = [];
      for (const msg of result) {
        const prev = merged[merged.length - 1];
        if (prev && prev.role === msg.role) {
          const hasTools = (c: ApiMessage["content"]) =>
            Array.isArray(c) &&
            (c as Array<{ type: string }>).some(
              (b) => b.type === "tool_use" || b.type === "tool_result",
            );
          if (!hasTools(prev.content) && !hasTools(msg.content)) {
            const toText = (c: ApiMessage["content"]): string =>
              typeof c === "string"
                ? c
                : (c as ApiContentBlock[])
                    .filter((b) => b.type === "text")
                    .map((b) => (b as ApiTextContent).text)
                    .join("\n");
            prev.content = toText(prev.content) + "\n" + toText(msg.content);
          } else {
            merged.push(msg);
          }
        } else {
          merged.push(msg);
        }
      }

      msgs = merged;
    }

    // Final fallback: if everything was stripped, provide a minimal user message
    if (msgs.length === 0) msgs = [{ role: "user", content: TRIM_MARKER }];

    // Prepend trim marker if we trimmed
    if (this.messages.length > MAX_MESSAGES) {
      msgs = [{ role: "user", content: TRIM_MARKER }, ...msgs];
      // Re-merge if first two are both user
      if (msgs.length > 1 && msgs[0].role === "user" && msgs[1].role === "user") {
        const t0 = typeof msgs[0].content === "string" ? msgs[0].content : "";
        const t1 = typeof msgs[1].content === "string" ? msgs[1].content : "";
        if (t0 && t1) {
          msgs = [{ role: "user", content: t0 + "\n" + t1 }, ...msgs.slice(2)];
        }
      }
    }

    return msgs;
  }

  // ── Human-readable timeline ─────────────────────────────────────────

  /** Print a concise timeline of the conversation for debugging. */
  timeline(): string {
    const entries: TimelineEntry[] = [];

    for (let i = 0; i < this.messages.length; i++) {
      const msg = this.messages[i];

      if (msg.role === "user") {
        if (typeof msg.content === "string") {
          const preview = msg.content.length > 60 ? msg.content.slice(0, 60) + "…" : msg.content;
          entries.push({ index: i, role: "user", summary: `text: "${preview}"` });
        } else if (Array.isArray(msg.content)) {
          const parts: string[] = [];
          for (const b of msg.content as Array<{ type: string; tool_use_id?: string; content?: string; is_error?: boolean }>) {
            if (b.type === "tool_result") {
              const preview = b.content
                ? b.content.length > 40 ? b.content.slice(0, 40) + "…" : b.content
                : "(empty)";
              parts.push(`tool_result[${b.tool_use_id?.slice(-6)}]${b.is_error ? " ERROR" : ""}: ${preview}`);
            } else {
              parts.push(b.type);
            }
          }
          entries.push({ index: i, role: "user", summary: parts.join(" + ") });
        }
      } else {
        if (Array.isArray(msg.content)) {
          const parts: string[] = [];
          for (const b of msg.content as ApiContentBlock[]) {
            if (b.type === "text") {
              const t = (b as ApiTextContent).text;
              const preview = t.length > 40 ? t.slice(0, 40) + "…" : t;
              parts.push(`text: "${preview}"`);
            } else if (b.type === "tool_use") {
              const tu = b as ApiToolUseContent;
              parts.push(`tool_use[${tu.id.slice(-6)}]: ${tu.name}`);
            }
          }
          entries.push({ index: i, role: "assistant", summary: parts.join(" + ") });
        } else {
          entries.push({ index: i, role: "assistant", summary: "(non-array content)" });
        }
      }
    }

    // Format with issues highlighted
    const issues = this.validate();
    const issuesByIndex = new Map<number, HistoryIssue[]>();
    for (const issue of issues) {
      if ("index" in issue) {
        const list = issuesByIndex.get(issue.index) || [];
        list.push(issue);
        issuesByIndex.set(issue.index, list);
      }
    }

    const lines: string[] = [`── History Timeline (${this.messages.length} messages) ──`];
    for (const entry of entries) {
      const arrow = entry.role === "user" ? "→" : "←";
      const tag = entry.role === "user" ? "USER" : "ASST";
      let line = `  ${String(entry.index).padStart(2)} ${arrow} [${tag}] ${entry.summary}`;

      const entryIssues = issuesByIndex.get(entry.index);
      if (entryIssues) {
        for (const issue of entryIssues) {
          line += `\n        ⚠ ${formatIssue(issue)}`;
        }
      }
      lines.push(line);
    }

    // Global issues (no index)
    for (const issue of issues) {
      if (!("index" in issue)) {
        lines.push(`  ⚠ ${formatIssue(issue)}`);
      }
    }

    if (issues.length === 0) {
      lines.push("  ✓ No issues found");
    } else {
      lines.push(`  ✗ ${issues.length} issue(s) found`);
    }

    return lines.join("\n");
  }
}

function formatIssue(issue: HistoryIssue): string {
  switch (issue.type) {
    case "orphaned_tool_use":
      return `ORPHANED tool_use: ${issue.toolName} [${issue.toolUseId.slice(-6)}]`;
    case "orphaned_tool_result":
      return `ORPHANED tool_result: [${issue.toolUseId.slice(-6)}]`;
    case "consecutive_roles":
      return `CONSECUTIVE ${issue.role} at indices ${issue.indices.join(", ")}`;
    case "missing_user_start":
      return "History does not start with a user message";
    case "trailing_assistant":
      return "History ends with assistant (Opus doesn't support prefill)";
  }
}
