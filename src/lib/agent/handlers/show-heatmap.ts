import type { BetaToolUseBlock } from "@anthropic-ai/sdk/resources/beta/messages";
import type { GatedToolHandler } from "./types";
import type { HeatmapBlock } from "../types";

export const showHeatmapHandler: GatedToolHandler = {
  name: "show_heatmap",
  type: "gated",
  approveLabel: "Render Heatmap",
  blockKind: "heatmap",
  vizTracking: "viz",

  createBlock(toolUse: BetaToolUseBlock) {
    const { sql, title, reasoning } = toolUse.input as {
      sql: string;
      title: string;
      reasoning: string;
    };
    return {
      kind: "heatmap" as const,
      toolUseId: toolUse.id,
      title,
      reasoning,
      sql,
      status: "pending" as const,
    };
  },

  async execute(toolUseId, ctx) {
    const block = ctx.getBlock(toolUseId) as HeatmapBlock;
    const rows = await ctx.dbQuery(block.sql);

    const numericCols =
      rows.length > 0
        ? Object.keys(rows[0]).filter(
            (k) => k !== "label" && typeof rows[0][k] === "number",
          )
        : [];

    const hmData = rows.map((row) => ({
      label: String(row.label ?? ""),
      values: Object.fromEntries(
        numericCols.map((c) => [c, Number(row[c]) || 0]),
      ),
    }));

    ctx.updateBlock(toolUseId, {
      status: "done",
      data: hmData,
      columns: numericCols,
    });

    return `Heatmap rendered (${hmData.length} rows × ${numericCols.length} columns). Describe what pattern you expect from this data.`;
  },
};
