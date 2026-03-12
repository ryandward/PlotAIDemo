import type { GatedToolHandler } from "./types";
import type { ApiToolUseContent, RStatBlock } from "../types";

export const runRHandler: GatedToolHandler = {
  name: "run_r",
  type: "gated",
  approveLabel: "Run R",
  blockKind: "rstat",
  vizTracking: "query",

  createBlock(toolUse: ApiToolUseContent) {
    const { sql, code, reasoning } = toolUse.input as {
      sql: string;
      code: string;
      reasoning: string;
    };
    return {
      kind: "rstat" as const,
      toolUseId: toolUse.id,
      reasoning,
      sql,
      code,
      status: "pending" as const,
    };
  },

  async execute(toolUseId, ctx) {
    const block = ctx.getBlock(toolUseId) as RStatBlock;

    const res = await fetch("/api/rstat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql: block.sql, code: block.code }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "R stats failed" }));
      throw new Error(err.error || `R stats failed (${res.status})`);
    }

    const { output, warnings } = await res.json();
    const result = warnings
      ? `${output}\n\n[warnings] ${warnings}`
      : output || "(No output)";

    ctx.updateBlock(toolUseId, { status: "done", result });
    return result;
  },
};
