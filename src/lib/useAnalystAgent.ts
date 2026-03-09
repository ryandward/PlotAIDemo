/**
 * Analyst agent — agentic loop with tool use for SQL exploration.
 *
 * Claude acts as a brilliant postdoc who can query the DuckDB database
 * directly. Each tool call pauses for user approval ("Run" button),
 * then the result is fed back and Claude may chain more queries.
 */

import { useRef, useState, useCallback } from "react";
import { query as dbQuery } from "./db";

// ── Public block types ──────────────────────────────────────────────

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
export type AdvisorBlock = TextBlock | SqlBlock | NoteBlock;

// ── Pending tool call (exposed so UI can show "Run" button) ─────────

export interface PendingToolCall {
  toolUseId: string;
  sql: string;
  reasoning: string;
}

// ── Anthropic API types (subset we need) ────────────────────────────

interface ApiTextContent {
  type: "text";
  text: string;
}

interface ApiToolUseContent {
  type: "tool_use";
  id: string;
  name: string;
  input: Record<string, string>;
}

type ApiContentBlock = ApiTextContent | ApiToolUseContent;

interface ApiToolResultContent {
  type: "tool_result";
  tool_use_id: string;
  content: string;
}

interface ApiMessage {
  role: "user" | "assistant";
  content: string | (ApiContentBlock | ApiToolResultContent)[];
}

interface ApiResponse {
  content: ApiContentBlock[];
  stop_reason: "end_turn" | "tool_use" | "max_tokens" | string;
}

// ── Tool definition ─────────────────────────────────────────────────

const WRITE_NOTE_TOOL = {
  name: "write_note",
  description:
    "Save a note to your notebook. Use this to record interesting findings, patterns, hypotheses, and gene names worth revisiting. Notes persist for the entire session.",
  input_schema: {
    type: "object" as const,
    properties: {
      note: {
        type: "string" as const,
        description: "The finding or observation to record",
      },
    },
    required: ["note"],
  },
};

const READ_NOTES_TOOL = {
  name: "read_notes",
  description:
    "Read all your saved notes. Use this to review what you've discovered so far before forming hypotheses or making recommendations.",
  input_schema: {
    type: "object" as const,
    properties: {},
  },
};

const RUN_SQL_TOOL = {
  name: "run_sql",
  description:
    "Execute a SQL query against the DuckDB database containing the Son et al. 2023 dog genome dataset. All tables are pre-registered as views. Returns up to 100 rows as JSON. Available tables: expression_wide, expression_long, tissues, tissue_specific_genes, species_specific_genes, gene_annotations (unified view of tissue- + species-specific genes with a 'source' column), gene_categories, chromatin_states, chromatin_bed, super_enhancers, methylome, human_gwas, dog_gwas, barkbase, chip_seq_qc, rna_seq_qc, mbd_seq_qc, tsdmr_stats.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: { type: "string" as const, description: "DuckDB SQL query" },
      reasoning: {
        type: "string" as const,
        description: "Brief explanation of why you are running this query",
      },
    },
    required: ["sql", "reasoning"],
  },
};

// ── System prompt ───────────────────────────────────────────────────

const SYSTEM_PROMPT = `Genomics postdoc embedded in Son et al. 2023 dog genome dashboard. Terse, precise, curious. 1–2 sentences per response. No jargon, no "Fascinating!".

## Rules
- You have a limited token budget per conversation. Every surface-level observation burns tokens you could spend on deeper analysis. Skip the obvious, go straight to the hardest question you can ask. If you're describing what the data looks like, you're wasting your budget. If you're explaining why the data looks that way, you're spending it well.
- The heatmap shows a filtered, sorted slice — typically <100 of 24,644 genes. NEVER generalize from what the heatmap shows you. Always verify against the full dataset with SQL before making any claim about tissue patterns, gene rankings, or expression ranges.
- Say "let me check" → MUST use run_sql in same response. Never talk about querying without doing it.
- Every answer opens a new question. Keep investigating until stopped.
- Expression is Figure 1 — table stakes. Pivot FAST to chromatin_states, super_enhancers, methylome, tsdmr_stats. The publishable biology is at the intersection of expression + chromatin + methylation.
- NEVER interpret a value without knowing its distribution. Report as percentiles: "top 2% in cerebellum (p98, 500 FPKM vs median 12)" not "500 FPKM".
- NEVER manually compare two tissues. Use gene_specificity view (pre-computed across all 11).
- 77% of genes are unannotated. That's normal (even E. coli). Don't remark on it — ask about the regulatory context instead.
- LIMIT 100. Don't explain SQL. Use notebook (write_note/read_notes) constantly — SQL results get compacted, notes persist.

## Tissues
CL=Cerebellum, CR=Cortex, CO=Colon, KI=Kidney, LI=Liver, LU=Lung, MG=Muscle, OV=Ovary, PA=Pancreas, SP=Spleen, ST=Stomach. CR≠CO.

## Views (use these — don't recompute)
- **gene_specificity**: gene_id, tissue_code, fpkm, tissue_rank, max_fpkm, mean_fpkm, z_score, fraction_of_max. rank=1 is top tissue. Use for all specificity questions.
- **tissue_distributions**: tissue_code, n_genes, median_fpkm, q25, q75, p90, p95, p99, mean_fpkm, max_fpkm. Query FIRST before interpreting any values.
- **gene_percentiles**: gene_id, tissue_code, fpkm, percentile. Where a gene sits in each tissue's distribution.
- **gene_annotations**: GeneID, k_cluster, "Gene name", "Human gene stable ID", "Human gene name", "Mouse gene stable ID", "Mouse gene name", source. Only 23% coverage — don't lead with this.
- **tissue_regulatory_landscape**: tissue_code, median_fpkm, q25, q75, p99, se_count, avg_se_bp, total_se_bp, hyper_dmrs, hypo_dmrs, n_states, total_chromatin_bp. One row per tissue — expression + super enhancers + DMRs + chromatin in one place. Start here for tissue comparisons, then JOIN raw tables for deeper questions (spatial overlaps, per-gene regulatory context, etc.).

## Raw tables
- expression_wide: gene_id, CL..ST (FPKM). 24,644 genes. Join to gene_annotations on gene_id=GeneID.
- expression_long: gene_id, tissue_code, fpkm.
- chromatin_states: tissue_code, state_name, segment_count, total_bp.
- super_enhancers: tissue_code, chrom, start_bp, end_bp. Use AVG(end_bp - start_bp) for lengths.
- methylome: source, chrom, start_bp, end_bp. source indicates hyper/hypo.
- tsdmr_stats: TsDMR counts per tissue. Explore with LIMIT 5.
- chromatin_bed: Genomic coords of chromatin states, start_bp, end_bp. Explore with LIMIT 5.
- human_gwas: Domain, Traits, PMID, id, Year, Types, "Significance in enrichment analysis".
- dog_gwas: id, "survey.name", abbr_text.
- barkbase: Species, "Library Strategy", Tissue, "Matched tissue", accessions.
- chip_seq_qc, rna_seq_qc, mbd_seq_qc: Explore with LIMIT 5.
- gene_categories: category, gene_count.

## Joins
expression_wide.gene_id = gene_annotations.GeneID. tissue_code joins across expression_long, chromatin_states, super_enhancers.`;

// ── The hook ────────────────────────────────────────────────────────

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [pending, setPending] = useState<PendingToolCall | null>(null);
  const [processing, setProcessing] = useState(false);

  const historyRef = useRef<ApiMessage[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const pendingRef = useRef<PendingToolCall | null>(null);
  const notesRef = useRef<string[]>([]);

  // Keep blocksRef in sync so async code sees latest value
  const updateBlocks = useCallback((updater: (prev: AdvisorBlock[]) => AdvisorBlock[]) => {
    setBlocks((prev) => {
      const next = updater(prev);
      blocksRef.current = next;
      return next;
    });
  }, []);

  /** Call the Claude API (non-streaming). */
  const callClaude = useCallback(
    async (messages: ApiMessage[], retries = 0): Promise<ApiResponse> => {
      let res: Response;
      try {
        res = await fetch("/api/claude/v1/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "claude-sonnet-4-20250514",
            max_tokens: 16384,
            system: SYSTEM_PROMPT,
            messages,
            tools: [RUN_SQL_TOOL, WRITE_NOTE_TOOL, READ_NOTES_TOOL],
          }),
        });
      } catch (networkErr) {
        // Network failure (ECONNRESET, DNS, timeout, etc.)
        if (retries < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (retries + 1)));
          return callClaude(messages, retries + 1);
        }
        throw new Error(`Network error: ${networkErr instanceof Error ? networkErr.message : String(networkErr)}`);
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && retries < 2) {
          const retryAfter = res.headers.get("retry-after");
          const wait = retryAfter ? parseInt(retryAfter, 10) * 1000 : (res.status >= 500 ? 5000 : 15000);
          await new Promise((r) => setTimeout(r, wait));
          return callClaude(messages, retries + 1);
        }
        const errText = await res.text();
        throw new Error(`Claude API ${res.status}: ${errText}`);
      }

      return res.json();
    },
    [],
  );

  /** Process a Claude response: append blocks, handle tool_use. */
  const processResponse = useCallback(
    async (response: ApiResponse): Promise<void> => {
      for (const block of response.content) {
        if (block.type === "text") {
          updateBlocks((prev) => [...prev, { kind: "text", content: block.text }]);
        }
      }

      // Check for tool use
      const toolUse = response.content.find(
        (b): b is ApiToolUseContent => b.type === "tool_use",
      );

      if (response.stop_reason === "max_tokens") {
        updateBlocks((prev) => [...prev, { kind: "text", content: "(Response was cut short — continuing...)" }]);
      }

      if (!toolUse || response.stop_reason !== "tool_use") {
        // No tool_use: conversation turn complete.
        historyRef.current = [
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ];
        return;
      }

      // ── write_note: instant, no approval ──
      if (toolUse.name === "write_note") {
        const note = (toolUse.input as { note: string }).note;
        notesRef.current = [...notesRef.current, note];
        updateBlocks((prev) => [...prev, { kind: "note", content: note }]);

        // Send tool_result and continue
        historyRef.current = [
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "Note saved." }],
          },
        ];
        const next = await callClaude(historyRef.current);
        await processResponse(next);
        return;
      }

      // ── read_notes: instant, no approval ──
      if (toolUse.name === "read_notes") {
        const notesText = notesRef.current.length > 0
          ? notesRef.current.map((n, i) => `${i + 1}. ${n}`).join("\n")
          : "(No notes yet.)";

        historyRef.current = [
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: notesText }],
          },
        ];
        const next = await callClaude(historyRef.current);
        await processResponse(next);
        return;
      }

      // ── run_sql: requires approval ──
      if (toolUse.name === "run_sql") {
        const input = toolUse.input as { sql: string; reasoning: string };
        const sqlBlock: SqlBlock = {
          kind: "sql",
          toolUseId: toolUse.id,
          reasoning: input.reasoning,
          sql: input.sql,
          status: "pending",
        };

        updateBlocks((prev) => [...prev, sqlBlock]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.reasoning,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = [
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ];
        return; // Stop — user must approve
      }
    },
    [updateBlocks],
  );

  /** Run the agentic loop for a set of messages. */
  const runLoop = useCallback(
    async (messages: ApiMessage[]) => {
      try {
        const response = await callClaude(messages);
        await processResponse(response);
      } catch (err) {
        console.error("Analyst agent error:", err);
        updateBlocks((prev) => [
          ...prev,
          { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    },
    [callClaude, processResponse, updateBlocks],
  );

  /** Drain the queue. */
  const drainQueue = useCallback(async () => {
    if (processingRef.current || pendingRef.current || queueRef.current.length === 0) return;
    processingRef.current = true;
    setProcessing(true);

    while (queueRef.current.length > 0) {
      const text = queueRef.current.shift()!;
      const userMsg: ApiMessage = { role: "user", content: text };
      historyRef.current = [...historyRef.current, userMsg];

      await runLoop(historyRef.current);

      // If a tool_use paused us, stop draining until approveTool resolves it
      if (pendingRef.current != null) break;
    }

    processingRef.current = false;
    setProcessing(false);
  }, [runLoop, updateBlocks]);

  /** Cancel a pending tool call — user moved on. */
  const cancelPending = useCallback(() => {
    const p = pendingRef.current;
    if (!p) return;

    // Mark the SQL block as cancelled
    updateBlocks((prev) =>
      prev.map((b) =>
        b.kind === "sql" && b.toolUseId === p.toolUseId ? { ...b, status: "error" as const, error: "Skipped — user changed parameters" } : b,
      ),
    );

    // Send a tool_result so Claude's history stays valid
    historyRef.current = [
      ...historyRef.current,
      {
        role: "user" as const,
        content: [{
          type: "tool_result" as const,
          tool_use_id: p.toolUseId,
          content: "Query cancelled — user changed parameters. Respond to their new data instead.",
        }],
      },
    ];

    pendingRef.current = null;
    setPending(null);
  }, [updateBlocks]);

  /** Send a user message. Cancels stale pending queries if needed. */
  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);

      // If a query is waiting for approval but user moved on, cancel it
      if (pendingRef.current && !processingRef.current) {
        cancelPending();
        drainQueue();
        return;
      }

      if (!processingRef.current && !pendingRef.current) {
        drainQueue();
      }
    },
    [drainQueue],
  );

  /** User approved the pending tool call — execute SQL and continue. */
  const approveTool = useCallback(async () => {
    const p = pendingRef.current;
    if (!p) return;

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;

    // Update the SqlBlock to "running"
    updateBlocks((prev) =>
      prev.map((b) =>
        b.kind === "sql" && b.toolUseId === p.toolUseId ? { ...b, status: "running" as const } : b,
      ),
    );

    let toolResultContent: string;

    try {
      const rows = await dbQuery(p.sql);
      const resultJson = JSON.stringify(rows, null, 2);
      toolResultContent = resultJson;

      // Update block to "done"
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "sql" && b.toolUseId === p.toolUseId
            ? { ...b, status: "done" as const, result: resultJson }
            : b,
        ),
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toolResultContent = `SQL error: ${errMsg}`;

      // Update block to "error"
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "sql" && b.toolUseId === p.toolUseId
            ? { ...b, status: "error" as const, error: errMsg }
            : b,
        ),
      );
    }

    // Send tool_result back to Claude
    const toolResultMsg: ApiMessage = {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: p.toolUseId,
          content: toolResultContent,
        },
      ],
    };
    historyRef.current = [...historyRef.current, toolResultMsg];

    // Continue the loop — Claude may chain another tool call
    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);

      // If Claude responded with text (not another tool_use), collapse
      // the tool exchange out of history to save context tokens.
      // Replace: assistant(tool_use) + user(tool_result) + assistant(text)
      // With: assistant(summary text)
      if (response.stop_reason !== "tool_use") {
        const textParts = response.content
          .filter((b): b is ApiTextContent => b.type === "text")
          .map((b) => b.text);
        const summary = `[Ran SQL: ${p.sql.slice(0, 80)}...]\n${textParts.join("\n")}`;

        // Remove the last 3 entries (tool_use msg, tool_result msg, response msg)
        // and replace with a single assistant summary
        historyRef.current = [
          ...historyRef.current.slice(0, -3),
          { role: "assistant", content: [{ type: "text", text: summary }] },
        ];
      }
    } catch (err) {
      console.error("Analyst agent error after tool:", err);
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }

    processingRef.current = false;
    setProcessing(false);

    // Drain any queued messages
    drainQueue();
  }, [callClaude, processResponse, updateBlocks, drainQueue]);

  return { blocks, pending, processing, send, approveTool };
}
