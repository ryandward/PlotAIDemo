import type { BetaToolUseBlock } from "@anthropic-ai/sdk/resources/beta/messages";
import type { AdvisorBlock } from "../types";

// ── Context provided to all handlers (bridges handlers to React state) ──

export interface ToolContext {
  dbQuery(sql: string): Promise<Record<string, unknown>[]>;
  getBlock(toolUseId: string): AdvisorBlock | undefined;
  updateBlock(toolUseId: string, patch: Record<string, unknown>): void;
  readonly notes: string[];
  addNote(note: string): void;
  logQueryResult(reasoning: string, rows: Record<string, unknown>[]): void;
  readonly sqlCache: Map<string, string>;
  cacheSql(key: string, json: string): void;
  callIllustrator(
    data: Record<string, unknown>[],
    description: string,
  ): Promise<{ rejected: boolean; reason?: string; code?: string }>;
  renderGgplot(sql: string, code: string, width?: number, height?: number): Promise<{ imageUrl: string; plotIndex?: number }>;
}

// ── Intercept result (e.g. duplicate SQL rejection) ──

export interface InterceptResult {
  block: AdvisorBlock;
  toolResult: string;
  isError: boolean;
}

// ── Handler types ──

/** Executes immediately — no user approval needed. */
export interface AutoToolHandler {
  readonly name: string;
  readonly type: "auto";
  handle(
    toolUse: BetaToolUseBlock,
    ctx: ToolContext,
  ): Promise<{ block?: AdvisorBlock; result: string }>;
}

/** User clicks a single approve button to execute. */
export interface GatedToolHandler {
  readonly name: string;
  readonly type: "gated";
  readonly approveLabel: string;
  readonly blockKind: string;
  readonly vizTracking: "query" | "viz";
  intercept?(toolUse: BetaToolUseBlock, ctx: ToolContext): InterceptResult | null;
  createBlock(toolUse: BetaToolUseBlock): AdvisorBlock;
  execute(toolUseId: string, ctx: ToolContext): Promise<string>;
}

/** User picks between two options (e.g. Illustrate / Skip). */
export interface VoteToolHandler {
  readonly name: string;
  readonly type: "vote";
  readonly blockKind: string;
  readonly upLabel: string;
  readonly downLabel: string;
  readonly vizTracking: "query" | "viz";
  createBlock(toolUse: BetaToolUseBlock): AdvisorBlock;
  executeUp(toolUseId: string, ctx: ToolContext): Promise<string>;
  executeDown(toolUseId: string, ctx: ToolContext): Promise<string>;
}

export type ToolHandler = AutoToolHandler | GatedToolHandler | VoteToolHandler;
