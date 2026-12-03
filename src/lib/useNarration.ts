/**
 * useNarration — asks Claude to describe a dataset from its schema, streaming token by token.
 * Triggered manually via the returned `narrate()` function.
 */

import { useCallback, useRef, useState } from "react";
import { claude, describeAiError, keyHeaders } from "./aiClient";
import { clearAiError, reportAiError } from "./aiErrorStore";
import { NARRATION_MODEL } from "./claudeModels";
import { getSharedAiApiKey } from "./aiKeyStore";
import { query as dbQuery } from "./db";

interface NarrationResult {
  text: string;
  loading: boolean;
  narrate: () => void;
}

export function useNarration(table: string, context?: string): NarrationResult {
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const requestIdRef = useRef(0);

  const narrate = useCallback(() => {
    const requestId = ++requestIdRef.current;
    setText("");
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

        // 2. Stream from Claude via the relay
        const stream = claude.messages.stream({
            model: NARRATION_MODEL,
            max_tokens: 200,
            // Thinking would eat the 200-token budget; with no tools this means no thinking at all.
            thinking: { type: "between_tools" },
            messages: [
              {
                role: "user",
                content: `You are a postdoc helping a scientist understand a dataset they just loaded into an interactive browser-based explorer. This data comes from a comprehensive dog epigenome study (BarkBase) profiling multiple tissues.${context ? ` Context: ${context}` : ""}\n\nHere is the schema:\n\n${schema}\nWrite 2-3 sentences explaining what they are looking at and what the columns mean. Be clear, grounded, helpful. No markdown. No greeting.`,
              },
            ],
        }, keyHeaders(getSharedAiApiKey() || undefined));

        stream.on("text", (_delta, snapshot) => {
          if (requestIdRef.current !== requestId) return;
          setText(snapshot);
        });
        await stream.finalMessage();
        clearAiError();
      } catch (e) {
        reportAiError(describeAiError(e));
        console.warn("Narration failed:", e);
      } finally {
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    })();
  }, [table, context]);

  return { text, loading, narrate };
}
