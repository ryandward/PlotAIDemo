import type { BetaToolUseBlock } from "@anthropic-ai/sdk/resources/beta/messages";
import type { VoteToolHandler } from "./types";
import type { PlotBlock } from "../types";

export const requestFigureHandler: VoteToolHandler = {
  name: "request_figure",
  type: "vote",
  blockKind: "plot",
  upLabel: "Illustrate",
  downLabel: "Skip",
  vizTracking: "viz",

  createBlock(toolUse: BetaToolUseBlock) {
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
      return `The illustrator could not draw this: ${result.reason}. Request it again as one relationship, naming which column goes on which axis.`;
    }

    // Step 3: Render the figure (with one retry on R errors)
    let code = result.code!;
    ctx.updateBlock(toolUseId, { code, data: rows });

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const rendered = await ctx.renderGgplot(block.sql, code);
        ctx.updateBlock(toolUseId, { status: "done", imageUrl: rendered.imageUrl, plotIndex: rendered.plotIndex, code });
        const image = await ctx.figureImage(rendered);
        if (!image) {
          return "The figure rendered and the reader can see it, but it could not be sent to you as an image. Describe it from the data you queried, and say that you are doing so.";
        }
        return {
          text:
            "The figure rendered. It is attached exactly as the reader sees it. Look at it before you write: say what it shows, " +
            "and if it does not show the finding you are reporting, or its labels cannot be read, request it once more and name the specific fix.",
          image,
        };
      } catch (renderErr) {
        const errMsg =
          renderErr instanceof Error ? renderErr.message : String(renderErr);

        if (attempt === 0) {
          // Feed the R error back to the illustrator so it can fix its code
          ctx.updateBlock(toolUseId, { status: "rendering", error: undefined });
          const retry = await ctx.callIllustrator(
            rows,
            `${block.title}\n\nPREVIOUS CODE FAILED with this R error:\n${errMsg}\n\nFix the code. Do not repeat the same mistake.`,
          );
          if (!retry.rejected && retry.code) {
            code = retry.code;
            ctx.updateBlock(toolUseId, { code });
            continue;
          }
        }

        ctx.updateBlock(toolUseId, { status: "error", error: errMsg });
        return `The figure failed to render twice: ${errMsg}. Request it again with a simpler description of the same comparison, or draw it with show_heatmap.`;
      }
    }

    // Unreachable, but satisfies TS
    return "Figure processing complete.";
  },

  async executeDown(toolUseId, ctx) {
    ctx.updateBlock(toolUseId, { status: "done", feedback: "down" });
    return "Figure skipped. Do NOT revise or retry. Move on to a completely new biological question.";
  },
};
