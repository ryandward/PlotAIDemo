import type { AutoToolHandler } from "./types";

export const readNotesHandler: AutoToolHandler = {
  name: "read_notes",
  type: "auto",

  async handle(_toolUse, ctx) {
    const text =
      ctx.notes.length > 0
        ? ctx.notes.map((n, i) => `${i + 1}. ${n}`).join("\n")
        : "(No notes yet.)";
    return { result: text };
  },
};
