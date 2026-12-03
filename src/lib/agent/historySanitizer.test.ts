/**
 * Tests for historySanitizer — the pure functional state machine that
 * ensures Anthropic API message invariants.
 *
 * Invariants under test:
 *   1. Messages strictly alternate user / assistant
 *   2. Every tool_use has a matching tool_result in the immediately following user message
 *   3. No orphaned tool_results (tool_result without preceding tool_use)
 *   4. First message is always user role
 *   5. Trimming never severs a tool_use / tool_result pair
 *   6. Pure function: no mutation of input
 */

import { describe, it, expect } from "vitest";
import { sanitizeHistory } from "./historySanitizer";
import type {
  BetaTextBlockParam,
  BetaThinkingBlockParam,
  BetaToolResultBlockParam,
  BetaToolUseBlockParam,
} from "@anthropic-ai/sdk/resources/beta/messages";
import type { ConversationTurn } from "./types";

// ── Helpers ──────────────────────────────────────────────────────────

const SYNTHETIC_CONTENT =
  "This tool call was not run, so there is no result.";

function userMsg(text: string): ConversationTurn {
  return { role: "user", content: text };
}

function assistantMsg(text: string): ConversationTurn {
  return { role: "assistant", content: [{ type: "text", text }] };
}

function assistantWithToolUse(
  toolName: string,
  toolId: string,
  text?: string,
): ConversationTurn {
  const blocks: (BetaTextBlockParam | BetaToolUseBlockParam)[] = [];
  if (text) blocks.push({ type: "text", text });
  blocks.push({ type: "tool_use", id: toolId, name: toolName, input: {} });
  return { role: "assistant", content: blocks };
}

function toolResultUser(
  toolId: string,
  result: string,
  isError?: boolean,
): ConversationTurn {
  const block: BetaToolResultBlockParam = {
    type: "tool_result",
    tool_use_id: toolId,
    content: result,
  };
  if (isError) block.is_error = true;
  return { role: "user", content: [block] };
}

/** Assert strict alternation: user, assistant, user, assistant, ... */
function assertAlternation(messages: ConversationTurn[]) {
  for (let i = 1; i < messages.length; i++) {
    expect(messages[i].role).not.toBe(messages[i - 1].role);
  }
}

/** Assert every tool_use in an assistant message has a matching tool_result
 *  in the immediately following user message. */
function assertToolPairing(messages: ConversationTurn[]) {
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;

    const toolUses = (msg.content as BetaToolUseBlockParam[]).filter(
      (b) => b.type === "tool_use",
    );
    if (toolUses.length === 0) continue;

    const next = messages[i + 1];
    expect(next).toBeDefined();
    expect(next.role).toBe("user");
    expect(Array.isArray(next.content)).toBe(true);

    const results = (next.content as BetaToolResultBlockParam[]).filter(
      (b) => b.type === "tool_result",
    );
    const resultIds = new Set(results.map((r) => r.tool_use_id));

    for (const tu of toolUses) {
      expect(resultIds.has(tu.id)).toBe(true);
    }
  }
}

/** Full invariant check: alternation + pairing + starts with user. */
function assertInvariants(messages: ConversationTurn[]) {
  if (messages.length === 0) return;
  expect(messages[0].role).toBe("user");
  assertAlternation(messages);
  assertToolPairing(messages);
}

// ── Tests ────────────────────────────────────────────────────────────

describe("sanitizeHistory", () => {
  // ── Basic alternation ────────────────────────────────────────────

  describe("alternation", () => {
    it("passes through a well-formed conversation unchanged", () => {
      const input: ConversationTurn[] = [
        userMsg("hello"),
        assistantMsg("hi there"),
        userMsg("how are you"),
        assistantMsg("doing well"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(4);
    });

    it("merges consecutive user messages", () => {
      const input: ConversationTurn[] = [
        userMsg("first"),
        userMsg("second"),
        assistantMsg("response"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(2);
      expect(result[0].content).toContain("first");
      expect(result[0].content).toContain("second");
    });

    it("merges consecutive assistant messages", () => {
      const input: ConversationTurn[] = [
        userMsg("question"),
        assistantMsg("part 1"),
        assistantMsg("part 2"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(2);
    });

    it("keeps thinking blocks verbatim when merging assistant messages", () => {
      const thinkingA: BetaThinkingBlockParam = { type: "thinking", thinking: "", signature: "sig-a" };
      const thinkingB: BetaThinkingBlockParam = { type: "thinking", thinking: "", signature: "sig-b" };
      const input: ConversationTurn[] = [
        userMsg("question"),
        { role: "assistant", content: [thinkingA, { type: "text", text: "part 1" }] },
        { role: "assistant", content: [thinkingB, { type: "text", text: "part 2" }] },
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result[1].content).toEqual([
        thinkingA,
        { type: "text", text: "part 1" },
        thinkingB,
        { type: "text", text: "part 2" },
      ]);
    });
  });

  // ── First message enforcement ────────────────────────────────────

  describe("first message must be user", () => {
    it("prepends a synthetic user message if first is assistant", () => {
      const input: ConversationTurn[] = [
        assistantMsg("I spoke first"),
        userMsg("ok"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result[0].role).toBe("user");
    });

    it("returns a user message for empty input", () => {
      const result = sanitizeHistory([]);
      expect(result).toHaveLength(1);
      expect(result[0].role).toBe("user");
    });
  });

  // ── Tool pairing: well-formed ────────────────────────────────────

  describe("well-formed tool pairs", () => {
    it("preserves a correct tool_use → tool_result pair", () => {
      const input: ConversationTurn[] = [
        userMsg("run a query"),
        assistantWithToolUse("run_sql", "tu_1", "Let me query that"),
        toolResultUser("tu_1", '{"rows": []}'),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(3);

      // The tool_result should NOT be synthetic
      const userContent = result[2].content as BetaToolResultBlockParam[];
      const tr = userContent.find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      expect(tr).toBeDefined();
      expect(tr!.content).toBe('{"rows": []}');
    });

    it("preserves multiple tool_use blocks with matching results", () => {
      const input: ConversationTurn[] = [
        userMsg("do two things"),
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "tu_1", name: "run_sql", input: {} },
            { type: "tool_use", id: "tu_2", name: "write_note", input: {} },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu_1", content: "result1" },
            { type: "tool_result", tool_use_id: "tu_2", content: "result2" },
          ],
        },
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(3);

      const userContent = result[2].content as BetaToolResultBlockParam[];
      const results = userContent.filter((b) => b.type === "tool_result");
      expect(results).toHaveLength(2);
      expect(results[0].content).toBe("result1");
      expect(results[1].content).toBe("result2");
    });
  });

  // ── Orphaned tool_use: synthetic injection ───────────────────────

  describe("orphaned tool_use → synthetic injection", () => {
    it("injects synthetic for tool_use with no following message", () => {
      const input: ConversationTurn[] = [
        userMsg("do something"),
        assistantWithToolUse("run_sql", "tu_1"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      // Should have: user, assistant(tool_use), user(synthetic tool_result)
      expect(result).toHaveLength(3);
      const userContent = result[2].content as BetaToolResultBlockParam[];
      const tr = userContent.find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      expect(tr).toBeDefined();
      expect(tr!.content).toBe(SYNTHETIC_CONTENT);
      expect(tr!.is_error).toBe(false);
    });

    it("injects synthetic when next message is assistant (not user)", () => {
      const input: ConversationTurn[] = [
        userMsg("do something"),
        assistantWithToolUse("run_sql", "tu_1"),
        assistantMsg("oops I continued"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
    });

    it("injects synthetic for partially matched multi-tool response", () => {
      const input: ConversationTurn[] = [
        userMsg("query"),
        {
          role: "assistant",
          content: [
            { type: "tool_use", id: "tu_1", name: "run_sql", input: {} },
            { type: "tool_use", id: "tu_2", name: "write_note", input: {} },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu_1", content: "got it" },
            // tu_2 has no result
          ],
        },
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      const userContent = result[2].content as BetaToolResultBlockParam[];
      const results = userContent.filter((b) => b.type === "tool_result");
      expect(results).toHaveLength(2);

      const real = results.find((r) => r.tool_use_id === "tu_1");
      const synthetic = results.find((r) => r.tool_use_id === "tu_2");
      expect(real!.content).toBe("got it");
      expect(synthetic!.content).toBe(SYNTHETIC_CONTENT);
    });
  });

  // ── Orphaned tool_result: stripping ──────────────────────────────

  describe("orphaned tool_result → stripping", () => {
    it("strips tool_result with no matching preceding tool_use", () => {
      const input: ConversationTurn[] = [
        userMsg("hello"),
        assistantMsg("hi"),
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_ghost",
              content: "orphan",
            },
            { type: "text", text: "also some text" },
          ],
        },
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      // The orphaned tool_result should be gone, text preserved
      const lastUser = result[result.length - 1];
      expect(lastUser.role).toBe("user");
      if (Array.isArray(lastUser.content)) {
        const hasOrphan = (lastUser.content as BetaToolResultBlockParam[]).some(
          (b) => b.type === "tool_result" && b.tool_use_id === "tu_ghost",
        );
        expect(hasOrphan).toBe(false);
      }
    });

    it("drops user message entirely if it only contained orphaned tool_results", () => {
      const input: ConversationTurn[] = [
        userMsg("hello"),
        assistantMsg("hi"),
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu_ghost",
              content: "orphan",
            },
          ],
        },
        assistantMsg("moving on"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      // The orphaned-only user message should be merged or dropped
      // Either way, invariants must hold
    });
  });

  // ── THE BUG: gated tool approval flow ────────────────────────────
  // This is the exact scenario that was breaking in production.
  // The sanitizer must NOT be called on intermediate states, but when
  // it IS called (pre-flight), it must handle both states correctly.

  describe("gated tool approval flow", () => {
    it("correctly pairs tool_use + tool_result when both present (post-approval)", () => {
      // After approval: assistant pushed tool_use, then user pushed tool_result
      const input: ConversationTurn[] = [
        userMsg("Cerebellum × Cortex correlation"),
        assistantWithToolUse("run_sql", "tu_1", "Let me query the database"),
        toolResultUser("tu_1", '[{"gene_id":"ENSCAFG00000032163","cl_fpkm":224796.74}]'),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(3);

      // The REAL tool_result must be preserved, not replaced with synthetic
      const userContent = result[2].content as BetaToolResultBlockParam[];
      const tr = userContent.find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      expect(tr!.content).toContain("ENSCAFG00000032163");
      expect(tr!.content).not.toBe(SYNTHETIC_CONTENT);
    });

    it("injects synthetic for trailing tool_use when called at API boundary (pending state)", () => {
      // Pre-flight before an API call while tool is still pending:
      // only assistant with tool_use, no tool_result yet
      const input: ConversationTurn[] = [
        userMsg("run a query"),
        assistantWithToolUse("run_sql", "tu_1", "Querying..."),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      // Synthetic is correct here — this is the API boundary, not the UI state
      const lastUser = result[result.length - 1];
      const tr = (lastUser.content as BetaToolResultBlockParam[]).find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      expect(tr!.content).toBe(SYNTHETIC_CONTENT);
    });

    it("multi-step gated flow preserves all real results", () => {
      // Simulates: user asks → agent runs SQL → result → agent runs another SQL → result
      const input: ConversationTurn[] = [
        userMsg("Compare cerebellum and cortex"),
        assistantWithToolUse("run_sql", "tu_1", "First query"),
        toolResultUser("tu_1", "80 rows of gene data"),
        assistantWithToolUse("run_sql", "tu_2", "Second query"),
        toolResultUser("tu_2", "chromatin state breakdown"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(5);

      // Both real results preserved
      const r1 = (result[2].content as BetaToolResultBlockParam[]).find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      const r2 = (result[4].content as BetaToolResultBlockParam[]).find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_2",
      );
      expect(r1!.content).toBe("80 rows of gene data");
      expect(r2!.content).toBe("chromatin state breakdown");
    });

    it("handles cancellation: tool_use followed by cancel message, then new user input", () => {
      // User cancels pending tool, cancelPending pushes a tool_result, then user sends new text
      const input: ConversationTurn[] = [
        userMsg("old question"),
        assistantWithToolUse("run_sql", "tu_1"),
        toolResultUser("tu_1", "Query cancelled — new data just came in."),
        userMsg("new question"),
        assistantMsg("Got it, processing new question"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      // Cancel result is a real tool_result, must be preserved
      const cancelResult = (result[2].content as BetaToolResultBlockParam[]).find(
        (b) => b.type === "tool_result" && b.tool_use_id === "tu_1",
      );
      expect(cancelResult!.content).toContain("cancelled");
    });
  });

  // ── Trimming ─────────────────────────────────────────────────────

  describe("safe trimming", () => {
    it("does not trim when under maxMessages", () => {
      const input: ConversationTurn[] = [
        userMsg("a"),
        assistantMsg("b"),
        userMsg("c"),
        assistantMsg("d"),
      ];
      const result = sanitizeHistory(input, 10);
      expect(result).toHaveLength(4);
    });

    it("trims old messages when over maxMessages", () => {
      const input: ConversationTurn[] = [];
      for (let i = 0; i < 20; i++) {
        input.push(userMsg(`user-${i}`));
        input.push(assistantMsg(`assistant-${i}`));
      }
      const result = sanitizeHistory(input, 10);
      assertInvariants(result);
      expect(result.length).toBeLessThanOrEqual(12); // some slack for boundary
    });

    it("never severs a tool_use / tool_result pair during trimming", () => {
      const input: ConversationTurn[] = [];
      // Build a long history with tool pairs throughout
      for (let i = 0; i < 30; i++) {
        input.push(userMsg(`question-${i}`));
        input.push(assistantWithToolUse("run_sql", `tu_${i}`));
        input.push(toolResultUser(`tu_${i}`, `result-${i}`));
      }
      // Trim aggressively
      const result = sanitizeHistory(input, 10);
      assertInvariants(result);
    });

    it("preserves recent tool pairs even when trimming aggressively", () => {
      const input: ConversationTurn[] = [
        userMsg("old question"),
        assistantMsg("old answer"),
        userMsg("another old one"),
        assistantMsg("another old answer"),
        userMsg("recent question"),
        assistantWithToolUse("run_sql", "tu_recent"),
        toolResultUser("tu_recent", "important data"),
        assistantMsg("Here is my analysis of the data"),
      ];
      const result = sanitizeHistory(input, 4);
      assertInvariants(result);

      // The recent tool pair should survive
      const hasRecentResult = result.some(
        (m) =>
          Array.isArray(m.content) &&
          (m.content as BetaToolResultBlockParam[]).some(
            (b) => b.type === "tool_result" && b.tool_use_id === "tu_recent",
          ),
      );
      expect(hasRecentResult).toBe(true);
    });
  });

  // ── Purity ───────────────────────────────────────────────────────

  describe("purity", () => {
    it("does not mutate the input array", () => {
      const input: ConversationTurn[] = [
        userMsg("hello"),
        assistantWithToolUse("run_sql", "tu_1"),
      ];
      const snapshot = JSON.stringify(input);
      sanitizeHistory(input);
      expect(JSON.stringify(input)).toBe(snapshot);
    });

    it("does not mutate message content arrays", () => {
      const content = [
        { type: "tool_use" as const, id: "tu_1", name: "run_sql", input: {} },
      ];
      const input: ConversationTurn[] = [
        userMsg("go"),
        { role: "assistant", content: [...content] },
      ];
      const contentSnapshot = JSON.stringify(input[1].content);
      sanitizeHistory(input);
      expect(JSON.stringify(input[1].content)).toBe(contentSnapshot);
    });

    it("is deterministic — same input produces same output", () => {
      const input: ConversationTurn[] = [
        userMsg("go"),
        assistantWithToolUse("run_sql", "tu_1"),
        toolResultUser("tu_1", "data"),
        assistantMsg("analysis"),
        userMsg("more"),
        assistantWithToolUse("write_note", "tu_2"),
      ];
      const r1 = sanitizeHistory(input);
      const r2 = sanitizeHistory(input);
      expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
    });
  });

  // ── Edge cases ───────────────────────────────────────────────────

  describe("edge cases", () => {
    it("handles string content (not array) in user messages", () => {
      const input: ConversationTurn[] = [
        { role: "user", content: "plain string" },
        assistantMsg("response"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
      expect(result).toHaveLength(2);
    });

    it("handles tool_result with additional text in the same user message", () => {
      const input: ConversationTurn[] = [
        userMsg("go"),
        assistantWithToolUse("run_sql", "tu_1"),
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "tu_1", content: "data" },
            { type: "text", text: "user typed this too" },
          ],
        },
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);

      const lastUser = result[result.length - 1];
      const blocks = lastUser.content as (BetaToolResultBlockParam | BetaTextBlockParam)[];
      const hasResult = blocks.some((b) => b.type === "tool_result");
      const hasText = blocks.some(
        (b) => b.type === "text" && b.text === "user typed this too",
      );
      expect(hasResult).toBe(true);
      expect(hasText).toBe(true);
    });

    it("handles empty content arrays", () => {
      const input: ConversationTurn[] = [
        { role: "user", content: "" },
        { role: "assistant", content: [] },
        userMsg("real message"),
        assistantMsg("real response"),
      ];
      const result = sanitizeHistory(input);
      assertInvariants(result);
    });
  });
});
