/**
 * historySanitizer — pure functional pipeline for Anthropic message history.
 *
 * The Anthropic API is a strict state machine:
 *   - Messages must alternate user / assistant
 *   - Every tool_use in an assistant message must have a matching tool_result
 *     in the IMMEDIATELY FOLLOWING user message
 *   - First message must be user role
 *
 * sanitizeHistory takes a raw message array and returns a clean, API-ready
 * copy in a single deterministic forward pass — no mutation, no while loops.
 */

import type {
  ApiMessage,
  ApiContentBlock,
  ApiTextContent,
  ApiToolUseContent,
  ApiToolResultContent,
} from "./types";

const SYNTHETIC_CONTENT =
  "Pipeline execution halted manually. Await next sequence of instructions. Do not retry.";

// ── Type guards ──────────────────────────────────────────────────────

function isToolUse(b: { type: string }): b is ApiToolUseContent {
  return b.type === "tool_use";
}

function isToolResult(b: { type: string }): b is ApiToolResultContent {
  return b.type === "tool_result";
}

// ── Content helpers ──────────────────────────────────────────────────

/** Check if message content is plain text only, so it can be collapsed to a string. */
function isTextOnly(content: ApiMessage["content"]): boolean {
  if (typeof content === "string") return true;
  return content.every((b) => b.type === "text");
}

/**
 * Extract plain text from message content.
 *
 * Uses paragraph breaks (\n\n) between blocks — never a single \n,
 * which could split a markdown heading from its body or break a fenced
 * code block boundary.
 */
function extractText(content: ApiMessage["content"]): string {
  if (typeof content === "string") return content;
  return (content as ApiContentBlock[])
    .filter((b): b is ApiTextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n\n");
}

/** Normalize content to a flat block array. */
function toBlocks(
  content: ApiMessage["content"],
): Array<ApiContentBlock | ApiToolResultContent> {
  if (typeof content === "string") {
    return content ? [{ type: "text" as const, text: content }] : [];
  }
  return [...content];
}

/**
 * Safely merge two same-role messages.
 *
 * Text-only: extracts text from both and combines with a paragraph break.
 * Anything else: concatenates block arrays so tool_use / tool_result payloads
 * are never string-mangled and thinking blocks are never dropped.
 */
function safeMerge(a: ApiMessage, b: ApiMessage): ApiMessage {
  if (isTextOnly(a.content) && isTextOnly(b.content)) {
    const textA = extractText(a.content);
    const textB = extractText(b.content);
    if (!textA) return { ...b };
    if (!textB) return { ...a };
    return { role: a.role, content: `${textA}\n\n${textB}` };
  }
  // At least one has non-text blocks — merge at block level to preserve structure
  return {
    role: a.role,
    content: [...toBlocks(a.content), ...toBlocks(b.content)],
  };
}

/** Push a message, merging with the tail of result if same role. */
function pushOrMerge(result: ApiMessage[], msg: ApiMessage): void {
  const last = result[result.length - 1];
  if (last?.role === msg.role) {
    console.warn(`[HistorySanitizer] Merged consecutive ${msg.role} messages to satisfy strict alternation.`);
    result[result.length - 1] = safeMerge(last, msg);
  } else {
    result.push(msg);
  }
}

/** Create a synthetic tool_result for an unmatched tool_use. */
function makeSynthetic(toolUseId: string): ApiToolResultContent {
  return {
    type: "tool_result",
    tool_use_id: toolUseId,
    content: SYNTHETIC_CONTENT,
    is_error: false,
  };
}

// ── Main pipeline ────────────────────────────────────────────────────

/**
 * Produce a clean, API-ready message array from raw conversation history.
 *
 * Pure function — does not mutate the input. Deterministic single-pass pipeline:
 *   1. Forward pass: fix orphaned tool_use, strip orphaned tool_result, merge consecutive roles
 *   2. Trim to maxMessages at a safe boundary
 *   3. Ensure the result starts with a user message
 */
export function sanitizeHistory(
  rawMessages: ApiMessage[],
  maxMessages = 80,
): ApiMessage[] {
  const result: ApiMessage[] = [];

  for (let i = 0; i < rawMessages.length; i++) {
    const msg = rawMessages[i];

    // ── Assistant with tool_use: pair with the following message ─────
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      const toolUses = (msg.content as ApiContentBlock[]).filter(isToolUse);

      if (toolUses.length > 0) {
        pushOrMerge(result, msg);

        const toolUseIdSet = new Set(toolUses.map((t) => t.id));
        const next = rawMessages[i + 1];

        // Collect blocks from the next user message (if one follows)
        let nextBlocks: Array<ApiContentBlock | ApiToolResultContent> = [];
        let consumeNext = false;

        if (next?.role === "user") {
          consumeNext = true;
          nextBlocks =
            typeof next.content === "string"
              ? [{ type: "text" as const, text: next.content }]
              : [...(next.content as Array<ApiContentBlock | ApiToolResultContent>)];
        }

        // Partition: matched tool_results, orphaned tool_results, other content.
        const matchedResults = nextBlocks.filter(
          (b) => isToolResult(b) && toolUseIdSet.has(b.tool_use_id),
        );
        const droppedResults = nextBlocks.filter(
          (b) => isToolResult(b) && !toolUseIdSet.has(b.tool_use_id),
        );
        const otherContent = nextBlocks.filter((b) => !isToolResult(b));

        for (const dropped of droppedResults) {
          console.warn(
            `[HistorySanitizer] Stripped orphaned tool_result missing tool_use ID: ${(dropped as ApiToolResultContent).tool_use_id}`,
          );
        }

        // Synthetics for tool_use IDs that have no matching result
        const coveredIds = new Set(
          matchedResults
            .filter(isToolResult)
            .map((b) => b.tool_use_id),
        );
        const uncoveredToolUses = toolUses.filter((t) => !coveredIds.has(t.id));
        const synthetics = uncoveredToolUses.map((t) => makeSynthetic(t.id));

        for (const tu of uncoveredToolUses) {
          console.warn(
            `[HistorySanitizer] Injected synthetic tool_result for orphaned tool_use: ${tu.name}`,
          );
        }

        // Build user response: results first (real + synthetic), then other content
        const userBlocks: Array<ApiContentBlock | ApiToolResultContent> = [
          ...matchedResults,
          ...synthetics,
          ...otherContent,
        ];

        if (userBlocks.length > 0) {
          pushOrMerge(result, {
            role: "user",
            content: userBlocks as ApiMessage["content"],
          });
        }

        if (consumeNext) i++;
        continue;
      }
    }

    // ── User with tool_results not consumed by pair processing above ──
    // These tool_results have no preceding assistant tool_use — strip them.
    if (msg.role === "user" && Array.isArray(msg.content)) {
      const blocks = msg.content as Array<ApiContentBlock | ApiToolResultContent>;

      if (blocks.some(isToolResult)) {
        // Only keep tool_results that match the immediately preceding assistant
        const prev = result[result.length - 1];
        const validIds = new Set<string>();
        if (prev?.role === "assistant" && Array.isArray(prev.content)) {
          for (const b of prev.content as ApiContentBlock[]) {
            if (isToolUse(b)) validIds.add(b.id);
          }
        }

        const kept = blocks.filter(
          (b) =>
            !isToolResult(b) ||
            validIds.has((b as ApiToolResultContent).tool_use_id),
        );
        const strippedCount = blocks.length - kept.length;
        if (strippedCount > 0) {
          for (const b of blocks) {
            if (isToolResult(b) && !validIds.has(b.tool_use_id)) {
              console.warn(
                `[HistorySanitizer] Stripped orphaned tool_result missing tool_use ID: ${b.tool_use_id}`,
              );
            }
          }
        }

        if (kept.length > 0) {
          pushOrMerge(result, {
            role: "user",
            content: kept as ApiMessage["content"],
          });
        }
        continue;
      }
    }

    // ── Everything else (plain text user/assistant) ─────────────────
    pushOrMerge(result, msg);
  }

  // ── Stage 2: Trim to maxMessages at a safe boundary ──────────────
  const trimmed = safeTrim(result, maxMessages);

  // ── Stage 3: Ensure payload starts with user role ───────────────
  return forcePipelineStart(trimmed);
}

// ── Trimming ─────────────────────────────────────────────────────────

const TRIM_MARKER = "[Earlier pipeline logs truncated.]";

/**
 * Find a safe trim boundary by walking backwards from the end.
 *
 * A safe boundary is an index where the message is NOT a user message
 * containing tool_results tied to an earlier assistant's tool_use.
 * Cutting at a tool_result message would orphan it from its tool_use,
 * corrupting the state machine.
 *
 * Safe boundaries:
 *   - A user message with only text content (no tool_result blocks)
 *   - An assistant message with only text content (no tool_use blocks)
 *   - An assistant message with tool_use (its paired tool_result follows it)
 *
 * Unsafe boundaries:
 *   - A user message with tool_result blocks (severs the pair)
 */
function findSafeBoundary(messages: ApiMessage[], maxMessages: number): number {
  // Start at the position that would give us maxMessages from the end
  const earliest = messages.length - maxMessages;

  // Walk backwards from earliest to find a safe cut point.
  // We go backwards (toward index 0) because we want to keep as many
  // recent messages as possible.
  for (let i = earliest; i >= 0; i--) {
    const msg = messages[i];

    // A user message with tool_results is unsafe — it's the second half of a pair
    if (msg.role === "user" && Array.isArray(msg.content)) {
      if ((msg.content as Array<{ type: string }>).some((b) => b.type === "tool_result")) {
        continue; // unsafe — keep looking earlier
      }
    }

    // Everything else is a safe cut point
    return i;
  }

  // No safe boundary found — take everything from the start
  return 0;
}

/** Trim the clean array to approximately maxMessages at a safe pair boundary. */
function safeTrim(messages: ApiMessage[], maxMessages: number): ApiMessage[] {
  if (messages.length <= maxMessages) return messages;

  const boundary = findSafeBoundary(messages, maxMessages);
  return messages.slice(boundary);
}

/**
 * Ensure the message array starts with a user message.
 *
 * If trimming left an assistant message at the front, prepend a
 * synthetic user message so the Anthropic API accepts the payload.
 */
function forcePipelineStart(messages: ApiMessage[]): ApiMessage[] {
  if (messages.length === 0) {
    return [{ role: "user", content: TRIM_MARKER }];
  }

  if (messages[0].role === "user") return messages;

  // Assistant at front — prepend a user message
  return [{ role: "user", content: TRIM_MARKER }, ...messages];
}
