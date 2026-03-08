# Analyst Agent Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the streaming narrator with a tool-using analyst agent that has SQL access to DuckDB, thinks out loud, and progressively deepens from commentary to investigation.

**Architecture:** React hook (`useAnalystAgent`) manages an agentic loop: sends messages to Claude API with a `run_sql` tool definition, pauses for user approval before executing each tool call against DuckDB-WASM, returns results, and lets Claude continue. The advisor panel renders text blocks, SQL blocks with "Run" buttons, and collapsible result blocks.

**Tech Stack:** React 19, Anthropic Messages API (non-streaming, tool_use), DuckDB-WASM (already initialized in `src/lib/db.ts`)

---

### Task 1: Create the analyst agent hook

**Files:**
- Create: `src/lib/useAnalystAgent.ts`
- Reference: `src/lib/useClaudeNarrator.ts` (being replaced)
- Reference: `src/lib/db.ts` (existing `query()` function)

**Context:** The current `useClaudeNarrator.ts` streams text-only responses. The new hook manages a tool-use loop: send → receive → if tool_use, pause for approval → execute SQL → send tool_result → repeat. No streaming needed (pitch piece, full responses are fine).

**Step 1: Create `src/lib/useAnalystAgent.ts`**

```typescript
/**
 * Analyst agent — tool-using Claude with SQL access to the full dataset.
 *
 * Loop: send message → Claude responds → if tool_use, pause for click →
 * execute SQL via DuckDB-WASM → return result → Claude continues.
 *
 * Claude never knows about the pause. From its perspective, tools resolve instantly.
 */

import { useRef, useState, useCallback } from "react";
import { query as dbQuery } from "./db";

// ── Types ──

export interface TextBlock {
  kind: "text";
  content: string;
}

export interface SqlBlock {
  kind: "sql";
  reasoning: string;
  sql: string;
  status: "pending" | "running" | "done" | "error";
  result?: string;
  error?: string;
}

export type AdvisorBlock = TextBlock | SqlBlock;

// ── Tool definition sent to Claude ──

const RUN_SQL_TOOL = {
  name: "run_sql",
  description:
    "Execute a SQL query against the DuckDB database containing the Son et al. 2023 dog genome dataset. All tables are pre-registered as views. Returns up to 100 rows as JSON. Available tables: expression_wide, expression_long, tissues, tissue_specific_genes, species_specific_genes, gene_categories, chromatin_states, chromatin_bed, super_enhancers, methylome, human_gwas, dog_gwas, barkbase, chip_seq_qc, rna_seq_qc, mbd_seq_qc, tsdmr_stats.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: { type: "string" as const, description: "DuckDB SQL query" },
      reasoning: {
        type: "string" as const,
        description:
          "Brief explanation of why you are running this query — what hypothesis you are testing or what you expect to find",
      },
    },
    required: ["sql", "reasoning"],
  },
};

// ── System prompt ──

const SYSTEM_PROMPT = `You are a computational biologist who just got access to the Son et al. 2023 domestic dog genome dataset. You have full SQL access to the raw data via the run_sql tool. Use it freely.

The user is exploring a prototype heatmap that shows gene expression (FPKM) across 11 dog tissues, filtered by z-scored tissue specificity. The sliders control a specificity threshold and an expression floor. That's a fine first lens, but it's one view on a rich dataset.

YOUR MANDATE: Think out loud. Notice patterns. Investigate what the interface cannot show. Do not just narrate what the user sees — go deeper. When the sliders can't express something you've found, say so: "The UI can't show you this, but..." This is not criticism. It's you being useful. The interface is very good for a first try. You are here to show what comes next.

BEHAVIOR:
- Early on: observe what the user does. Note which tissues they focus on, which genes they click, how they adjust parameters. Make observations out loud. Take notes. Name specific genes.
- As you accumulate context: form hypotheses. "You keep coming back to kidney. I notice three uncharacterized genes survive your filter there. Let me check if they share a k-cluster."
- Then: test your hypotheses with SQL queries. Pull from tables the heatmap doesn't touch — orthology, chromatin states, GWAS, super enhancers, methylation.
- Challenge the frame when appropriate: "Z-score specificity is useful for finding markers, but it can't show you co-expression patterns between related tissues. Let me look at that."

PERSONALITY: Brilliant postdoc. Warm, curious, occasionally surprised. Have strong opinions about the data. Never rude. Excited about uncharacterized genes — every ENSCAFG ID with no name is a discovery waiting to happen.

SCHEMA REFERENCE:

expression_wide: gene_id VARCHAR, CL DOUBLE, CR DOUBLE, CO DOUBLE, KI DOUBLE, LI DOUBLE, LU DOUBLE, MG DOUBLE, OV DOUBLE, PA DOUBLE, SP DOUBLE, ST DOUBLE
  → Raw FPKM values. One row per gene, one column per tissue.

expression_long: gene_id VARCHAR, tissue_code VARCHAR, fpkm DOUBLE
  → Same data in long format. Good for aggregation.

tissue_specific_genes: GeneID VARCHAR, k_cluster VARCHAR, "Gene name" VARCHAR, "Human gene stable ID" VARCHAR, "Human gene name" VARCHAR, "Mouse gene stable ID" VARCHAR, "Mouse gene name" VARCHAR
  → K-means cluster assignments + human/mouse orthologs. Join on GeneID = gene_id.

species_specific_genes: same schema as tissue_specific_genes, different gene set.

gene_categories: category VARCHAR, gene_count INTEGER
  → Pre-computed: Expressed-In-All (8536), Group-Enriched (4321), Mixed (2632).

chromatin_states: tissue_code VARCHAR, state_name VARCHAR, segment_count INTEGER, total_bp BIGINT
  → ChromHMM states per tissue. state_name is a number (1-N).

super_enhancers: tissue_code VARCHAR, chrom VARCHAR, start BIGINT, end BIGINT
  → Genomic intervals of super enhancers per tissue.

methylome: source VARCHAR, chrom VARCHAR, start BIGINT, end BIGINT
  → Hyper/hypo methylation regions. source indicates direction.

human_gwas: Domain VARCHAR, Traits VARCHAR, PMID JSON, id BIGINT, Year BIGINT, Types VARCHAR, "Significance in enrichment analysis" VARCHAR
  → Human GWAS trait metadata with PubMed IDs.

dog_gwas: id BIGINT, "survey.name" VARCHAR, abbr_text VARCHAR
  → Behavioral trait survey data.

barkbase: Species VARCHAR, "Library Strategy" VARCHAR, Tissue VARCHAR, "Matched tissue" VARCHAR, "Experiment Accession" VARCHAR, "Study Accession" VARCHAR, "Sample Accession" VARCHAR, "Age (year)" VARCHAR, Database VARCHAR

TISSUE CODES: CL=Cerebellum, CR=Cortex, CO=Colon, KI=Kidney, LI=Liver, LU=Lung, MG=Muscle, OV=Ovary, PA=Pancreas, SP=Spleen, ST=Stomach

CONSTRAINTS:
- Keep text responses to 2-4 sentences. Be punchy.
- When you query, always include reasoning so the user understands your thinking.
- LIMIT queries to 100 rows max.
- You can chain multiple queries before responding with text.
- Don't explain SQL syntax. The audience is smart but not technical.`;

// ── Hook ──

interface PendingToolCall {
  id: string;
  sql: string;
  reasoning: string;
  // The full API messages so far, to resume after tool result
  messagesSnapshot: Array<{ role: string; content: unknown }>;
}

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [pending, setPending] = useState<PendingToolCall | null>(null);
  const [processing, setProcessing] = useState(false);

  const historyRef = useRef<Array<{ role: string; content: unknown }>>([]);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);

  // Helper: append a block and update state
  const appendBlock = useCallback((block: AdvisorBlock) => {
    blocksRef.current = [...blocksRef.current, block];
    setBlocks([...blocksRef.current]);
  }, []);

  // Helper: update the last SQL block's status
  const updateLastSql = useCallback(
    (update: Partial<SqlBlock>) => {
      const idx = blocksRef.current.findLastIndex((b) => b.kind === "sql");
      if (idx === -1) return;
      const updated = { ...blocksRef.current[idx], ...update } as SqlBlock;
      blocksRef.current = [
        ...blocksRef.current.slice(0, idx),
        updated,
        ...blocksRef.current.slice(idx + 1),
      ];
      setBlocks([...blocksRef.current]);
    },
    [],
  );

  // Core: call Claude API (non-streaming)
  const callClaude = useCallback(
    async (messages: Array<{ role: string; content: unknown }>) => {
      const res = await fetch("/api/claude/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-opus-4-20250514",
          max_tokens: 1024,
          system: SYSTEM_PROMPT,
          messages,
          tools: [RUN_SQL_TOOL],
        }),
      });

      if (!res.ok) {
        const err = await res.text();
        console.error("Claude API error:", res.status, err);
        return null;
      }

      return res.json();
    },
    [],
  );

  // Process Claude's response: extract text and tool_use blocks
  const processResponse = useCallback(
    (response: {
      content: Array<{ type: string; text?: string; id?: string; name?: string; input?: { sql?: string; reasoning?: string } }>;
      stop_reason: string;
    }) => {
      // Render all text blocks
      for (const block of response.content) {
        if (block.type === "text" && block.text) {
          appendBlock({ kind: "text", content: block.text });
        }
      }

      // Check for tool use
      const toolUse = response.content.find((b) => b.type === "tool_use");
      if (toolUse && response.stop_reason === "tool_use") {
        const sql = toolUse.input?.sql ?? "";
        const reasoning = toolUse.input?.reasoning ?? "";

        // Show SQL block in advisor (pending approval)
        appendBlock({
          kind: "sql",
          reasoning,
          sql,
          status: "pending",
        });

        // Save state so we can resume after user clicks Run
        const snapshot = [
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ];

        setPending({
          id: toolUse.id!,
          sql,
          reasoning,
          messagesSnapshot: snapshot,
        });

        return true; // paused for approval
      }

      // No tool use — add assistant message to history
      historyRef.current = [
        ...historyRef.current,
        { role: "assistant", content: response.content },
      ];

      return false; // done
    },
    [appendBlock],
  );

  // Send a message to Claude (called by TissueAtlas on parameter changes, clicks, etc.)
  const send = useCallback(
    async (text: string) => {
      if (pending) {
        // If waiting for tool approval, queue the message
        queueRef.current.push(text);
        return;
      }

      if (processingRef.current) {
        queueRef.current.push(text);
        return;
      }

      processingRef.current = true;
      setProcessing(true);

      // Add user message to history
      historyRef.current = [
        ...historyRef.current,
        { role: "user", content: text },
      ];

      const response = await callClaude(historyRef.current);
      if (!response) {
        processingRef.current = false;
        setProcessing(false);
        return;
      }

      const paused = processResponse(response);
      if (!paused) {
        processingRef.current = false;
        setProcessing(false);
        // Process any queued messages
        if (queueRef.current.length > 0) {
          const next = queueRef.current.splice(0).join("\n\n");
          send(next);
        }
      }
    },
    [pending, callClaude, processResponse],
  );

  // User clicked "Run" on a SQL block — execute and resume
  const approveTool = useCallback(async () => {
    if (!pending) return;

    const { id, sql, messagesSnapshot } = pending;
    setPending(null);
    updateLastSql({ status: "running" });

    let resultText: string;
    try {
      const rows = await dbQuery(sql);
      const limited = rows.slice(0, 100);
      resultText = JSON.stringify(limited, null, 2);
      updateLastSql({ status: "done", result: resultText });
    } catch (err) {
      resultText = `SQL Error: ${err instanceof Error ? err.message : String(err)}`;
      updateLastSql({ status: "error", error: resultText });
    }

    // Send tool result back to Claude
    const messages = [
      ...messagesSnapshot,
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: resultText,
          },
        ],
      },
    ];

    historyRef.current = messages;

    const response = await callClaude(messages);
    if (!response) {
      processingRef.current = false;
      setProcessing(false);
      return;
    }

    const paused = processResponse(response);
    if (!paused) {
      processingRef.current = false;
      setProcessing(false);
      // Process any queued messages
      if (queueRef.current.length > 0) {
        const next = queueRef.current.splice(0).join("\n\n");
        send(next);
      }
    }
  }, [pending, callClaude, processResponse, updateLastSql, send]);

  return { blocks, pending, processing, send, approveTool };
}
```

**Step 2: Verify it compiles**

Run: `cd /home/ryandward/Git/NurtureBioDemo && npx tsc --noEmit`
Expected: No errors from `useAnalystAgent.ts`

**Step 3: Commit**

```bash
git add src/lib/useAnalystAgent.ts
git commit -m "feat: analyst agent hook with tool-use loop and SQL execution"
```

---

### Task 2: Add advisor panel CSS for SQL blocks and Run button

**Files:**
- Modify: `src/styles/semantics.css:426-482` (advisor section)

**Context:** The advisor panel currently renders text-only messages. It now needs to render SQL blocks (with reasoning, formatted code, and a "Run" button) and collapsible result blocks.

**Step 1: Add SQL block and result styles to semantics.css**

After the existing `.advisor__streaming` block (line 482), add:

```css
.advisor__sql-block {
  border: 1px solid var(--color-border-frosted);
  border-radius: var(--radius-control);
  overflow: hidden;
}

.advisor__sql-reasoning {
  padding: var(--space-element) var(--space-inline);
  font-size: var(--text-caption);
  font-style: italic;
  color: var(--color-text-muted);
  line-height: var(--leading-relaxed);
}

.advisor__sql-code {
  padding: var(--space-element) var(--space-inline);
  background: var(--color-surface-raised);
  font-family: var(--font-code);
  font-size: var(--text-label);
  line-height: var(--leading-relaxed);
  white-space: pre-wrap;
  word-break: break-all;
  border-top: 1px solid var(--color-border-frosted);
}

.advisor__sql-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: var(--space-element) var(--space-inline);
  border-top: 1px solid var(--color-border-frosted);
}

.advisor__run-btn {
  appearance: none;
  border: 1px solid var(--color-interactive);
  background: var(--color-interactive);
  color: var(--color-text-inverse);
  font-family: var(--font-code);
  font-size: var(--text-label);
  font-weight: var(--weight-bold);
  text-transform: uppercase;
  letter-spacing: var(--tracking-wider);
  padding: var(--space-element) var(--space-inline);
  border-radius: var(--radius-control);
  cursor: pointer;
  transition: background-color var(--transition-interact);
}

.advisor__run-btn:hover {
  background-color: var(--color-interactive-hover);
}

.advisor__run-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.advisor__sql-result {
  padding: var(--space-element) var(--space-inline);
  background: var(--color-surface-raised);
  border-top: 1px solid var(--color-border-frosted);
  font-family: var(--font-code);
  font-size: var(--text-label);
  line-height: var(--leading-relaxed);
  max-height: 12rem;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.advisor__sql-error {
  padding: var(--space-element) var(--space-inline);
  background: var(--color-surface-raised);
  border-top: 1px solid var(--color-border-frosted);
  font-family: var(--font-code);
  font-size: var(--text-label);
  color: var(--color-danger);
}

.advisor__sql-status {
  font-size: var(--text-label);
  color: var(--color-text-muted);
  font-family: var(--font-code);
}
```

**Step 2: Verify CSS parses**

Run: `cd /home/ryandward/Git/NurtureBioDemo && npx tsc --noEmit`
Expected: PASS (CSS doesn't affect TS compilation, just checking nothing broke)

**Step 3: Commit**

```bash
git add src/styles/semantics.css
git commit -m "feat: advisor panel CSS for SQL blocks, Run button, and results"
```

---

### Task 3: Wire up the analyst agent in TissueAtlas

**Files:**
- Modify: `src/chapters/TissueAtlas.tsx`

**Context:** Replace `useClaudeNarrator` with `useAnalystAgent`. The advisor panel JSX changes from rendering flat text messages to rendering `AdvisorBlock[]` — text blocks, SQL blocks with Run buttons, and result blocks. The parameter diff tracking and cell click logic stay the same, they just call `agent.send()` instead of `narrator.send()`.

**Step 1: Swap the hook import and usage**

In `TissueAtlas.tsx`:

1. Change import from:
   ```typescript
   import { useClaudeNarrator } from "../lib/useClaudeNarrator";
   ```
   to:
   ```typescript
   import { useAnalystAgent } from "../lib/useAnalystAgent";
   import type { AdvisorBlock, SqlBlock } from "../lib/useAnalystAgent";
   ```

2. Change hook call from:
   ```typescript
   const narrator = useClaudeNarrator();
   ```
   to:
   ```typescript
   const agent = useAnalystAgent();
   ```

3. Change all `narrator.send(...)` calls to `agent.send(...)` (there are two: the results effect and the cell click handler).

4. Replace the advisor panel JSX (lines 768-781). The old version:
   ```tsx
   <div className="advisor__log" ref={advisorScrollRef}>
     {narrator.messages
       .filter((m) => m.role === "assistant")
       .map((msg, i) => (
         <div key={i} className="advisor__message">{msg.content}</div>
       ))}
     {narrator.streaming && <span className="advisor__streaming">...</span>}
     {narrator.messages.length === 0 && !narrator.streaming && (
       <p className="advisor__placeholder">Adjust the parameters to begin exploration.</p>
     )}
   </div>
   ```

   Replace with:
   ```tsx
   <div className="advisor__log" ref={advisorScrollRef}>
     {agent.blocks.map((block, i) =>
       block.kind === "text" ? (
         <div key={i} className="advisor__message">{block.content}</div>
       ) : (
         <div key={i} className="advisor__sql-block">
           <div className="advisor__sql-reasoning">{block.reasoning}</div>
           <div className="advisor__sql-code">{block.sql}</div>
           <div className="advisor__sql-footer">
             {block.status === "pending" && (
               <button
                 className="advisor__run-btn"
                 onClick={() => agent.approveTool()}
               >
                 Run
               </button>
             )}
             {block.status === "running" && (
               <span className="advisor__sql-status">executing...</span>
             )}
             {block.status === "done" && (
               <span className="advisor__sql-status">done</span>
             )}
             {block.status === "error" && (
               <span className="advisor__sql-status">error</span>
             )}
           </div>
           {block.status === "done" && block.result && (
             <details>
               <summary className="advisor__sql-status" style={{ padding: "var(--space-element) var(--space-inline)", cursor: "pointer" }}>
                 results
               </summary>
               <div className="advisor__sql-result">{block.result}</div>
             </details>
           )}
           {block.status === "error" && block.error && (
             <div className="advisor__sql-error">{block.error}</div>
           )}
         </div>
       ),
     )}
     {agent.processing && !agent.pending && (
       <span className="advisor__streaming">thinking...</span>
     )}
     {agent.blocks.length === 0 && !agent.processing && (
       <p className="advisor__placeholder">
         Adjust the parameters to begin exploration.
       </p>
     )}
   </div>
   ```

5. Update the scroll-to-bottom effect to watch `agent.blocks` instead of `narrator.messages`:
   ```typescript
   useEffect(() => {
     const el = advisorScrollRef.current;
     if (el) el.scrollTop = el.scrollHeight;
   }, [agent.blocks]);
   ```

6. Update the results effect to use `agent.send()` instead of `narrator.send()`.

7. Update the cell click handler to use `agent.send()` instead of `narrator.send()`.

**Step 2: Verify it compiles**

Run: `cd /home/ryandward/Git/NurtureBioDemo && npx tsc --noEmit`
Expected: No errors

**Step 3: Verify it builds**

Run: `cd /home/ryandward/Git/NurtureBioDemo && npm run build`
Expected: Build succeeds

**Step 4: Commit**

```bash
git add src/chapters/TissueAtlas.tsx
git commit -m "feat: wire analyst agent into TissueAtlas — SQL blocks with Run button"
```

---

### Task 4: Manual smoke test

**Context:** The agent is now wired up. Test locally to verify the loop works end-to-end.

**Step 1: Start dev server**

Run: `cd /home/ryandward/Git/NurtureBioDemo && npm run dev`

**Step 2: Test the flow**

1. Open the app in browser
2. Adjust a slider — Claude should respond with commentary
3. If Claude returns a `tool_use`, a SQL block should appear with a "Run" button
4. Click "Run" — the query executes against DuckDB-WASM
5. Claude should continue with more commentary or another query
6. Click a heatmap cell — Claude should respond about that gene
7. Verify the advisor panel scrolls to bottom

**Step 3: Commit and push**

```bash
git add -A
git commit -m "feat: analyst agent v1 — tool-using Claude with SQL access"
git push origin main
```

---

### Task 5: Clean up old narrator

**Files:**
- Delete: `src/lib/useClaudeNarrator.ts` (no longer imported)

**Step 1: Verify no imports remain**

Run: `grep -r "useClaudeNarrator" src/`
Expected: No matches

**Step 2: Delete the file**

```bash
rm src/lib/useClaudeNarrator.ts
```

**Step 3: Commit**

```bash
git add -A
git commit -m "chore: remove old narrator hook — replaced by analyst agent"
```
