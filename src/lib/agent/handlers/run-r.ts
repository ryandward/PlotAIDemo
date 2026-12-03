import type { BetaToolUseBlock } from "@anthropic-ai/sdk/resources/beta/messages";
import type { AutoToolHandler } from "./types";
import type { RStatBlock } from "../types";

export const runRHandler: AutoToolHandler = {
  name: "run_r",
  type: "auto",

  async handle(toolUse: BetaToolUseBlock, ctx) {
    const { sql, code, reasoning } = toolUse.input as {
      sql: string;
      code: string;
      reasoning: string;
    };

    const block: RStatBlock = {
      kind: "rstat",
      toolUseId: toolUse.id,
      reasoning,
      sql,
      code,
      status: "running",
    };

    const res = await fetch("/api/rstat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql, code }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: "R stats failed" }));
      const errMsg = err.error || `R stats failed (${res.status})`;
      block.status = "error";
      block.error = errMsg;
      return { block, result: `Error: ${errMsg}` };
    }

    const { output, warnings } = await res.json();
    const result = warnings
      ? `${output}\n\n[warnings] ${warnings}`
      : output || "(No output)";

    block.status = "done";
    block.result = result;
    return { block, result };
  },
};
