import type { BetaAssistantMessageParam, BetaUserMessageParam } from "@anthropic-ai/sdk/resources/beta/messages";

// ── Public block types ──────────────────────────────────────────────

export type UserBlock = { kind: "user"; content: string };
export type TextBlock = { kind: "text"; content: string };
export type SqlBlock = {
  kind: "sql";
  toolUseId: string;
  reasoning: string;
  sql: string;
  status: "pending" | "running" | "done" | "error";
  result?: string;
  error?: string;
};
export type NoteBlock = { kind: "note"; content: string };
export type HeatmapBlock = {
  kind: "heatmap";
  toolUseId: string;
  title: string;
  reasoning: string;
  sql: string;
  status: "pending" | "running" | "done" | "error";
  /** Rows: each has a label + numeric values keyed by column name */
  data?: { label: string; values: Record<string, number> }[];
  columns?: string[];
  error?: string;
};
export type RStatBlock = {
  kind: "rstat";
  toolUseId: string;
  reasoning: string;
  sql: string;
  code: string;
  status: "pending" | "running" | "done" | "error";
  result?: string;
  error?: string;
};
export type PlotBlock = {
  kind: "plot";
  toolUseId: string;
  title: string;
  sql: string;
  code?: string;          // filled by illustrator after approval
  data?: Record<string, unknown>[]; // SQL result rows for re-rendering
  status: "pending" | "rendering" | "done" | "error";
  feedback?: "up" | "down";
  imageUrl?: string;
  plotIndex?: number;      // httpgd plot index — resize = URL swap, no R re-execution
  error?: string;
};
export type ErrorBlock = { kind: "error"; content: string };
export type AdvisorBlock = UserBlock | TextBlock | ErrorBlock | SqlBlock | NoteBlock | HeatmapBlock | RStatBlock | PlotBlock;

// ── Pending tool call (exposed so UI can show "Run" button) ─────────

export interface PendingToolCall {
  toolUseId: string;
  toolName: string;
}

// ── Conversation history ────────────────────────────────────────────

/** A turn the advisor keeps in history. It never sends mid-conversation system messages. */
export type ConversationTurn = BetaUserMessageParam | BetaAssistantMessageParam;
