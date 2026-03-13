import type { VoteToolHandler } from "./types";
import type { ApiToolUseContent, PlotBlock } from "../types";

export const requestFigureHandler: VoteToolHandler = {
  name: "request_figure",
  type: "vote",
  blockKind: "plot",
  upLabel: "Illustrate",
  downLabel: "Skip",
  vizTracking: "viz",

  createBlock(toolUse: ApiToolUseContent) {
    const { sql, description } = toolUse.input as {
      sql: string;
      description: string;
    };
    return {
      kind: "plot" as const,
      toolUseId: toolUse.id,
      title: description,
      sql,
      status: "pending" as const,
    };
  },

  async executeUp(toolUseId, ctx) {
    const block = ctx.getBlock(toolUseId) as PlotBlock;
    ctx.updateBlock(toolUseId, { status: "rendering", feedback: "up" });

    // Step 1: Run SQL to get data
    const rows = await ctx.dbQuery(block.sql);

    // Step 2: Call illustrator agent
    const result = await ctx.callIllustrator(rows, block.title);

    if (result.rejected) {
      ctx.updateBlock(toolUseId, {
        status: "error",
        error: `Illustrator rejected: ${result.reason}`,
      });
      return `Illustrator REJECTED your figure request: ${result.reason}. This observation belongs in a note or show_heatmap, not a complex figure. Move on to deeper analysis.`;
    }

    // Step 3: Render the figure
    const code = result.code!;
    ctx.updateBlock(toolUseId, { code, data: rows });

    try {
      const { imageUrl, plotIndex } = await ctx.renderGgplot(block.sql, code);
      ctx.updateBlock(toolUseId, { status: "done", imageUrl, plotIndex });
      return "Figure rendered successfully. Move on to a NEW biological question.";
    } catch (renderErr) {
      const errMsg =
        renderErr instanceof Error ? renderErr.message : String(renderErr);
      ctx.updateBlock(toolUseId, { status: "error", error: errMsg });
      return `Figure failed to render: ${errMsg}. Move on — do not retry.`;
    }
  },

  async executeDown(toolUseId, ctx) {
    ctx.updateBlock(toolUseId, { status: "done", feedback: "down" });
    return "Figure skipped. Do NOT revise or retry. Move on to a completely new biological question.";
  },
};
