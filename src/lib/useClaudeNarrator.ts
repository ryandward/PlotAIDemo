/**
 * Claude narrator — streams conversational narration of user's
 * exploration of the tissue atlas heatmap.
 *
 * Two message sources:
 *   1. Parameter deltas (user turned a knob)
 *   2. Result summaries (DB query settled)
 *
 * Messages queue and process sequentially so Claude always sees
 * the full conversation history when responding.
 */

import { useRef, useState, useCallback } from "react";

export interface NarratorMessage {
  role: "user" | "assistant";
  content: string;
}

const SYSTEM_PROMPT = `You narrate a live exploration of gene expression data from the Son et al. 2023 study of the domestic dog genome. The heatmap shows which genes are switched on in which tissues — 11 tissue types from dogs.

The user has sliders that control how picky the filter is. "Specificity" means how exclusively a gene belongs to one tissue — a high-specificity gene lights up in one tissue and is dark everywhere else. "Expression floor" filters out genes that are barely active. The number shown (like "z=3.2") is just a measure of how standout a gene is — you don't need to explain the math, just what it means biologically.

You receive parameter changes and the resulting gene list.

Rules:
- 1–2 sentences. Plain English. No jargon, no stats terminology.
- Name specific genes and say what they actually do in the body — why they belong to that tissue.
- When a gene is expressed broadly across many tissues (blue everywhere), say so — it's likely essential for basic cell function (housekeeping) or something fundamental.
- Uncharacterized genes (ENSCAFG IDs with no name) are exciting, not frustrating. This is where science advances — a gene with no name that lights up strongly is a discovery waiting to happen. Speculate on what it might do based on its expression pattern.
- Build on what you said before. Notice patterns across interactions.
- Vary your openings. Be warm, curious, occasionally surprised.
- Talk like you're explaining to a smart investor, not a bioinformatician.`;

export function useClaudeNarrator() {
  const [messages, setMessages] = useState<NarratorMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const historyRef = useRef<NarratorMessage[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);

  const processQueue = useCallback(async () => {
    if (processingRef.current || queueRef.current.length === 0) return;
    processingRef.current = true;

    while (queueRef.current.length > 0) {
      // Coalesce any queued messages into one (user may have turned
      // a knob and results settled while we were streaming)
      const batch = queueRef.current.splice(0);
      const text = batch.join("\n\n");

      const userMsg: NarratorMessage = { role: "user", content: text };
      historyRef.current = [...historyRef.current, userMsg];
      setMessages([...historyRef.current]);
      setStreaming(true);

      try {
        const res = await fetch("/api/claude/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "claude-opus-4-20250514",
            max_tokens: 150,
            system: SYSTEM_PROMPT,
            messages: historyRef.current,
            stream: true,
          }),
        });

        if (!res.ok) {
          const err = await res.text();
          console.error("Claude API error:", res.status, err);
          setStreaming(false);
          processingRef.current = false;
          return;
        }

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let assistantText = "";
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();
            if (data === "[DONE]") continue;
            try {
              const event = JSON.parse(data);
              if (event.type === "content_block_delta" && event.delta?.text) {
                assistantText += event.delta.text;
                setMessages([
                  ...historyRef.current,
                  { role: "assistant", content: assistantText },
                ]);
              }
            } catch {
              // non-JSON SSE line (event:, etc.) — skip
            }
          }
        }

        if (assistantText) {
          const assistantMsg: NarratorMessage = { role: "assistant", content: assistantText };
          historyRef.current = [...historyRef.current, assistantMsg];
          setMessages([...historyRef.current]);
        }
      } catch (err) {
        console.error("Claude narration error:", err);
      }

      setStreaming(false);
    }

    processingRef.current = false;
  }, []);

  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);
      processQueue();
    },
    [processQueue],
  );

  return { messages, streaming, send };
}
