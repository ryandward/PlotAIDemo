import type { BetaToolUseBlock } from "@anthropic-ai/sdk/resources/beta/messages";
import type { AutoToolHandler } from "./types";

export const writeNoteHandler: AutoToolHandler = {
  name: "write_note",
  type: "auto",

  async handle(toolUse: BetaToolUseBlock, ctx) {
    const { note } = toolUse.input as { note: string };
    ctx.addNote(note);
    return {
      block: { kind: "note" as const, content: note },
      result: "Note saved.",
    };
  },
};
