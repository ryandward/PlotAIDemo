import type { GatedToolHandler, InterceptResult } from "./types";
import type { ApiToolUseContent, SqlBlock } from "../types";

export const runSqlHandler: GatedToolHandler = {
  name: "run_sql",
  type: "gated",
  approveLabel: "Approve Query",
  blockKind: "sql",
  vizTracking: "query",

  intercept(toolUse: ApiToolUseContent, ctx): InterceptResult | null {
    const { sql, reasoning } = toolUse.input as { sql: string; reasoning: string };
    const cacheKey = sql.replace(/\s+/g, " ").trim().toUpperCase();

    if (!ctx.sqlCache.has(cacheKey)) return null;

    return {
      block: {
        kind: "sql" as const,
        toolUseId: toolUse.id,
        reasoning: `(duplicate — blocked) ${reasoning}`,
        sql,
        status: "error" as const,
        error: "Blocked: duplicate query",
      },
      toolResult:
        "BLOCKED: You already ran this exact query. The result is in your notes. Do NOT re-run it. Ask a NEW question or use read_notes to review what you already know.",
      isError: true,
    };
  },

  createBlock(toolUse: ApiToolUseContent) {
    const { sql, reasoning } = toolUse.input as { sql: string; reasoning: string };
    return {
      kind: "sql" as const,
      toolUseId: toolUse.id,
      reasoning,
      sql,
      status: "pending" as const,
    };
  },

  async execute(toolUseId, ctx) {
    const block = ctx.getBlock(toolUseId) as SqlBlock;
    const rows = await ctx.dbQuery(block.sql);
    const resultJson = JSON.stringify(rows, null, 2);

    // Cache for duplicate detection
    const cacheKey = block.sql.replace(/\s+/g, " ").trim().toUpperCase();
    ctx.cacheSql(cacheKey, resultJson);

    // Persistent query log
    ctx.logQueryResult(block.reasoning, rows);

    // Auto-save schema exploration queries as notes
    const sqlUp = block.sql.toUpperCase().replace(/\s+/g, " ").trim();
    if (/\bDESCRIBE\b|INFORMATION_SCHEMA|\bLIMIT\s+[1-5]\b/.test(sqlUp) && rows.length <= 20) {
      const cols = rows.length > 0 ? Object.keys(rows[0]).join(", ") : "(empty)";
      const tableName = sqlUp.match(/(?:FROM|DESCRIBE)\s+(\w+)/i)?.[1] ?? "unknown";
      const autoNote = `Schema: ${tableName} — columns: ${cols} (${rows.length} sample rows)`;
      if (!ctx.notes.some((n) => n.includes(`Schema: ${tableName}`))) {
        ctx.addNote(autoNote);
      }
    }

    ctx.updateBlock(toolUseId, { status: "done", result: resultJson });
    return resultJson;
  },
};
