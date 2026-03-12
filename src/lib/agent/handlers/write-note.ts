import type { AutoToolHandler } from "./types";
import type { ApiToolUseContent } from "../types";

export const writeNoteHandler: AutoToolHandler = {
  name: "write_note",
  type: "auto",

  async handle(toolUse: ApiToolUseContent, ctx) {
    const { note } = toolUse.input as { note: string };
    ctx.addNote(note);
    return {
      block: { kind: "note" as const, content: note },
      result: "Note saved.",
    };
  },
};
