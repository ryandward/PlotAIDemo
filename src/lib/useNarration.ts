/**
 * useNarration — asks Claude to describe a dataset from its schema, streaming token by token.
 * Triggered manually via the returned `narrate()` function.
 */

import { useState, useCallback, useRef } from "react";
import { query as dbQuery } from "./db";

interface NarrationResult {
  text: string;
  loading: boolean;
  narrate: () => void;
}

export function useNarration(table: string, context?: string): NarrationResult {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const ranRef = useRef(false);

  const narrate = useCallback(() => {
    if (ranRef.current) return;
    ranRef.current = true;
    setLoading(true);

    (async () => {
      try {
        // 1. Get schema from DuckDB
        const descRows = await dbQuery(`DESCRIBE SELECT * FROM ${table}`);
        const countRows = await dbQuery(`SELECT count(*)::INT AS n FROM ${table}`);
        const rowCount = (countRows[0] as Record<string, unknown>).n;

        let schema = `Table: ${table} (${rowCount} rows)\n`;
        for (const row of descRows) {
          const r = row as Record<string, unknown>;
          schema += `  ${r.column_name}: ${r.column_type}\n`;
        }

        // 2. Stream from Claude via proxy
        const res = await fetch("/api/claude/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "claude-sonnet-4-20250514",
            max_tokens: 200,
            stream: true,
            messages: [
              {
                role: "user",
                content: `You are a postdoc helping a scientist understand a dataset they just loaded into an interactive browser-based explorer. This data comes from a comprehensive dog epigenome study (BarkBase) profiling multiple tissues.${context ? ` Context: ${context}` : ""}\n\nHere is the schema:\n\n${schema}\nWrite 2-3 sentences explaining what they are looking at and what the columns mean. Be clear, grounded, helpful. No markdown. No greeting.`,
              },
            ],
          }),
        });

        if (!res.ok) throw new Error(res.statusText);

        // Parse SSE stream
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let accumulated = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n");
          buffer = lines.pop()!;

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6);
            if (data === "[DONE]") continue;
            try {
              const event = JSON.parse(data);
              if (event.type === "content_block_delta" && event.delta?.text) {
                accumulated += event.delta.text;
                setText(accumulated);
              }
            } catch {
              // skip malformed chunks
            }
          }
        }
      } catch (e) {
        console.warn("Narration failed:", e);
      } finally {
        setLoading(false);
      }
    })();
  }, [table, context]);

  return { text, loading, narrate };
}
