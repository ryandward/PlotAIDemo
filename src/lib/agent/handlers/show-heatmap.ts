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

    // The heatmap is drawn in the reader's browser, so there is no image to
    // send back. The same numbers are, which lets the agent say what the
    // heatmap shows instead of guessing at it.
    const cell = (value: number) => (Number.isInteger(value) ? String(value) : value.toPrecision(3));
    const table = [
      ["label", ...numericCols].join(","),
      ...hmData.map((row) => [row.label, ...numericCols.map((column) => cell(row.values[column]))].join(",")),
    ].join("\n");
    return `The heatmap is on the reader's screen (${hmData.length} rows × ${numericCols.length} columns). It is not sent to you as an image. These are the values it shows, so describe the pattern from them:\n${table}`;
  },
};
