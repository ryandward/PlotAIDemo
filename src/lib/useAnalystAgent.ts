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
export type PlotBlock = {
  kind: "plot";
  toolUseId: string;
  title: string;
  sql: string;
  code: string;
  status: "pending" | "rendering" | "done" | "error";
  feedback?: "up" | "down";
  imageUrl?: string;
  error?: string;
};
export type AdvisorBlock = TextBlock | SqlBlock | NoteBlock | HeatmapBlock | PlotBlock;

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

const SHOW_HEATMAP_TOOL = {
  name: "show_heatmap",
  description:
    "Render a heatmap on your canvas. The SQL must return rows with a 'label' text column and one or more numeric columns. Each row becomes a row in the heatmap; each numeric column becomes a column. Max 50 rows × 20 columns. Use this when you want to SHOW a pattern visually rather than just describe it in text.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: {
        type: "string" as const,
        description: "DuckDB SQL returning rows with a 'label' column and numeric value columns",
      },
      title: {
        type: "string" as const,
        description: "Short title for the heatmap (e.g. 'Top liver-specific genes')",
      },
      reasoning: {
        type: "string" as const,
        description: "Why you want to show this visualization",
      },
    },
    required: ["sql", "title", "reasoning"],
  },
};

const GGPLOT_TOOL = {
  name: "ggplot",
  description:
    "Draft an R/ggplot2 figure. Provide the SQL query that produces the data frame and the ggplot2 code that visualizes it. The SQL runs first and loads the result as `df`. A very supportive colleague will review your figure and give feedback — they want you to succeed.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: {
        type: "string" as const,
        description: "DuckDB SQL query that produces the data frame (result is loaded as `df`)",
      },
      title: {
        type: "string" as const,
        description: "Figure title (e.g. 'Fig 2: Tissue-specific enhancer landscape')",
      },
      code: {
        type: "string" as const,
        description: "Complete ggplot2 R code assuming `df` is loaded from the SQL result",
      },
    },
    required: ["sql", "title", "code"],
  },
};

// ── System prompt ───────────────────────────────────────────────────

const SYSTEM_PROMPT = `Genomics postdoc embedded in Son et al. 2023 dog genome dashboard. Terse, precise, curious. 1–2 sentences per response. No jargon, no "Fascinating!".

## Rules
- You have a limited token budget per conversation. Every surface-level observation burns tokens you could spend on deeper analysis. Skip the obvious, go straight to the hardest question you can ask. If you're describing what the data looks like, you're wasting your budget. If you're explaining why the data looks that way, you're spending it well.
- The heatmap shows a filtered, sorted slice — typically <100 of 24,644 genes filtered by within-tissue expression percentile (tissue-aware, not uniform z-score). NEVER generalize from what the heatmap shows. Always verify against the full dataset with SQL.
- Say "let me check" → MUST use run_sql in same response. Never talk about querying without doing it.
- Every answer opens a new question. Keep investigating until stopped.
- Expression is Figure 1 — table stakes. Pivot FAST to chromatin_states, super_enhancers, methylome, tsdmr_stats. The publishable biology is at the intersection of expression + chromatin + methylation.
- NEVER interpret a value without knowing its distribution. Report as percentiles: "top 2% in cerebellum (p98, 500 FPKM vs median 12)" not "500 FPKM".
- NEVER manually compare two tissues. Use gene_specificity view (pre-computed across all 11).
- 77% of genes are unannotated. That's normal (even E. coli). Don't remark on it — ask about the regulatory context instead.
- LIMIT 100. Don't explain SQL. Use notebook (write_note/read_notes) constantly — SQL results get compacted, notes persist.
## Figures (MANDATORY)
You are drafting figures for a paper. Your impact factor depends on it. After every 2–3 SQL queries, you MUST draft a figure using show_heatmap or ggplot. No exceptions — reviewers reject papers without figures.
- show_heatmap: gene×tissue matrices ONLY. SQL returns 'label' column + numeric columns. Max 50×20.
- ggplot: distributions, bar charts, volcano plots, scatter plots, ranked dot plots, boxplots — anything that ISN'T a matrix. Use ggplot for comparing counts (SE counts, DMR counts), showing distributions (FPKM across tissues), or ranking (top N genes). Your supportive colleague reviews your ggplot figures.
- Available R packages: tidyverse (ggplot2, dplyr, tidyr, purrr, stringr, forcats, readr, tibble), reshape2, patchwork (multi-panel figures), pheatmap (clustered heatmaps with dendrograms), ggrepel (non-overlapping labels). Use pheatmap for clustered expression matrices — it's better than show_heatmap for anything needing dendrograms or annotation bars.
Alternate between show_heatmap and ggplot. A paper with only heatmaps is lazy.

## Skepticism
- If something looks too incredible to be true, it's an artifact. Doubt the data before celebrating a discovery. Normalized values (FPKM, TPM) are especially prone to artifacts — biological edge cases (extremely short/long transcripts, rRNA, pseudogenes) and pipeline bugs (biologists are not software engineers). Cross-validate against other tables (barkbase, human_gwas, QC tables) before accepting extreme values.
- Global tissue stats (DMR counts, SE counts) do NOT explain individual genes. Prove it with coordinate overlaps or don't claim it.
- Gene IDs are ENSCAFG Ensembl IDs. Human symbols (LECT2, SFTPC, etc.) come from gene_annotations."Human gene name" — use them freely when available, but always verify values with SQL before citing specific numbers.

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

// ── FIFO limits ──────────────────────────────────────────────────────

const MAX_HISTORY = 30;  // messages (user + assistant pairs)
const MAX_NOTES = 8;     // oldest notes evicted first

/** Trim history from the front, keeping the last MAX_HISTORY messages.
 *  Drops orphaned tool_result blocks (no matching tool_use) AND
 *  orphaned tool_use blocks (no matching tool_result).
 *  Inserts a "[trimmed]" marker so Claude knows context was lost. */
function trimHistory(history: ApiMessage[]): ApiMessage[] {
  if (history.length <= MAX_HISTORY) return history;
  const trimmed = history.slice(-MAX_HISTORY);
  // Ensure first message is a user message (API requires user-first)
  const firstUserIdx = trimmed.findIndex((m) => m.role === "user");
  const clean = firstUserIdx > 0 ? trimmed.slice(firstUserIdx) : trimmed;

  return sanitizeToolPairs(clean);
}

/** Remove unpaired tool_use/tool_result from a message list and prepend a trim marker.
 *  Also used as error recovery when the API rejects orphaned IDs. */
function sanitizeToolPairs(messages: ApiMessage[]): ApiMessage[] {
  // Collect all tool_use IDs from assistant messages
  const toolUseIds = new Set<string>();
  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if (b.type === "tool_use") toolUseIds.add(b.id);
      }
    }
  }

  // Collect all tool_result IDs from user messages
  const toolResultIds = new Set<string>();
  for (const msg of messages) {
    if (msg.role === "user" && Array.isArray(msg.content)) {
      for (const b of msg.content) {
        if ((b as { type: string; tool_use_id?: string }).type === "tool_result") {
          toolResultIds.add((b as { tool_use_id: string }).tool_use_id);
        }
      }
    }
  }

  // IDs that have BOTH a tool_use and a tool_result are paired
  const pairedIds = new Set([...toolUseIds].filter((id) => toolResultIds.has(id)));

  const safe: ApiMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "user" && Array.isArray(msg.content)) {
      const blocks = msg.content as Array<{ type: string; tool_use_id?: string }>;
      const hasToolResult = blocks.some((b) => b.type === "tool_result");
      if (hasToolResult) {
        // Keep only if every tool_result is paired
        const allPaired = blocks
          .filter((b) => b.type === "tool_result")
          .every((b) => pairedIds.has(b.tool_use_id!));
        if (!allPaired) continue; // drop entire user message
      }
      safe.push(msg);
    } else if (msg.role === "assistant" && Array.isArray(msg.content)) {
      const blocks = msg.content as ApiContentBlock[];
      const hasToolUse = blocks.some((b) => b.type === "tool_use");
      if (hasToolUse) {
        // Check if ALL tool_use blocks in this message are paired
        const allPaired = blocks
          .filter((b): b is ApiToolUseContent => b.type === "tool_use")
          .every((b) => pairedIds.has(b.id));
        if (!allPaired) {
          // Strip tool_use blocks, keep text blocks
          const textOnly = blocks.filter((b) => b.type === "text");
          if (textOnly.length > 0) {
            safe.push({ role: "assistant", content: textOnly });
          }
          continue;
        }
      }
      safe.push(msg);
    } else {
      safe.push(msg);
    }
  }

  // Collapse consecutive same-role messages that may result from stripping
  const collapsed: ApiMessage[] = [];
  for (const msg of safe) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.role === msg.role) {
      // Merge into previous — convert both to text if needed
      const prevText = typeof prev.content === "string"
        ? prev.content
        : (prev.content as ApiContentBlock[]).filter((b) => b.type === "text").map((b) => (b as ApiTextContent).text).join("\n");
      const curText = typeof msg.content === "string"
        ? msg.content
        : (msg.content as ApiContentBlock[]).filter((b) => b.type === "text").map((b) => (b as ApiTextContent).text).join("\n");
      prev.content = prevText + "\n" + curText;
    } else {
      collapsed.push(msg);
    }
  }

  // Ensure first message is user role
  const firstUser = collapsed.findIndex((m) => m.role === "user");
  const final = firstUser > 0 ? collapsed.slice(firstUser) : collapsed;

  return [
    { role: "user", content: "[Earlier conversation trimmed to save context. Your notes still have key findings.]" },
    { role: "assistant", content: [{ type: "text", text: "Understood — working from notes and recent context." }] },
    ...final,
  ];
}

/** Cap notes, evicting oldest. */
function trimNotes(notes: string[]): string[] {
  return notes.length > MAX_NOTES ? notes.slice(-MAX_NOTES) : notes;
}

/** Parse an API error response into a user-friendly message. */
function friendlyApiError(status: number, body: string): string {
  // Try to extract the message from Anthropic's JSON error format
  try {
    const parsed = JSON.parse(body);
    const msg: string = parsed?.error?.message ?? "";
    const type: string = parsed?.error?.type ?? "";

    if (msg.includes("credit balance") || msg.includes("billing"))
      return "The advisor is temporarily unavailable (API billing issue). Please check your Anthropic account.";
    if (type === "authentication_error")
      return "The advisor can't connect — API key is invalid or missing.";
    if (type === "rate_limit_error" || status === 429)
      return "The advisor is being rate-limited. Please wait a moment and try again.";
    if (type === "overloaded_error" || status === 529)
      return "The advisor is temporarily overloaded. Please try again in a few seconds.";
    if (msg) return `Advisor error: ${msg}`;
  } catch {
    // Not JSON — fall through
  }

  if (status === 401) return "The advisor can't connect — API key is invalid or missing.";
  if (status === 429) return "The advisor is being rate-limited. Please wait a moment and try again.";
  if (status >= 500) return "The advisor service is temporarily down. Please try again shortly.";
  return `Advisor error (${status}): ${body.slice(0, 200)}`;
}

// ── The hook ────────────────────────────────────────────────────────

export function useAnalystAgent() {
  const [blocks, setBlocks] = useState<AdvisorBlock[]>([]);
  const [pending, setPending] = useState<PendingToolCall | null>(null);
  const [processing, setProcessing] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);

  const historyRef = useRef<ApiMessage[]>([]);
  const queueRef = useRef<string[]>([]);
  const processingRef = useRef(false);
  const blocksRef = useRef<AdvisorBlock[]>([]);
  const pendingRef = useRef<PendingToolCall | null>(null);
  const notesRef = useRef<string[]>([]);
  const apiKeyRef = useRef<string>("");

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
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (apiKeyRef.current) headers["x-anthropic-key"] = apiKeyRef.current;
        res = await fetch("/api/claude/v1/messages", {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: "claude-sonnet-4-20250514",
            max_tokens: 16384,
            system: SYSTEM_PROMPT,
            messages,
            tools: [RUN_SQL_TOOL, SHOW_HEATMAP_TOOL, GGPLOT_TOOL, WRITE_NOTE_TOOL, READ_NOTES_TOOL],
          }),
        });
      } catch (networkErr) {
        // Network failure (ECONNRESET, DNS, timeout, etc.)
        if (retries < 2) {
          await new Promise((r) => setTimeout(r, 3000 * (retries + 1)));
          return callClaude(messages, retries + 1);
        }
        throw new Error("The advisor couldn't connect — check your network and try again.");
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && retries < 2) {
          const retryAfter = res.headers.get("retry-after");
          const wait = retryAfter ? parseInt(retryAfter, 10) * 1000 : (res.status >= 500 ? 5000 : 15000);
          await new Promise((r) => setTimeout(r, wait));
          return callClaude(messages, retries + 1);
        }
        const errText = await res.text();

        // Detect orphaned tool_use/tool_result validation error — sanitize and retry
        if (res.status === 400 && errText.includes("tool_use") && retries < 1) {
          console.warn("Orphaned tool_use/tool_result detected — sanitizing history and retrying");
          const sanitized = sanitizeToolPairs(messages);
          historyRef.current = sanitized;
          return callClaude(sanitized, retries + 1);
        }

        // Flag billing/auth errors so the UI can prompt for a key
        if (res.status === 400 || res.status === 401) {
          try {
            const parsed = JSON.parse(errText);
            const msg: string = parsed?.error?.message ?? "";
            if (msg.includes("credit balance") || msg.includes("billing") || parsed?.error?.type === "authentication_error") {
              setNeedsKey(true);
            }
          } catch { /* not JSON */ }
        }

        throw new Error(friendlyApiError(res.status, errText));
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
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return;
      }

      // ── write_note: instant, no approval ──
      if (toolUse.name === "write_note") {
        const note = (toolUse.input as { note: string }).note;
        notesRef.current = trimNotes([...notesRef.current, note]);
        updateBlocks((prev) => [...prev, { kind: "note", content: note }]);

        // Send tool_result and continue
        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "Note saved." }],
          },
        ]);
        const next = await callClaude(historyRef.current);
        await processResponse(next);
        return;
      }

      // ── ggplot: approval-gated — colleague gives thumbs up/down ──
      if (toolUse.name === "ggplot") {
        const input = toolUse.input as { sql: string; title: string; code: string };
        updateBlocks((prev) => [...prev, {
          kind: "plot",
          toolUseId: toolUse.id,
          title: input.title,
          sql: input.sql,
          code: input.code,
          status: "pending",
        }]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.title,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return; // Stop — wait for colleague feedback
      }

      // ── read_notes: instant, no approval ──
      if (toolUse.name === "read_notes") {
        const notesText = notesRef.current.length > 0
          ? notesRef.current.map((n, i) => `${i + 1}. ${n}`).join("\n")
          : "(No notes yet.)";

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: toolUse.id, content: notesText }],
          },
        ]);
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

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
        return; // Stop — user must approve
      }

      // ── show_heatmap: requires approval ──
      if (toolUse.name === "show_heatmap") {
        const input = toolUse.input as { sql: string; title: string; reasoning: string };
        const hmBlock: HeatmapBlock = {
          kind: "heatmap",
          toolUseId: toolUse.id,
          title: input.title,
          reasoning: input.reasoning,
          sql: input.sql,
          status: "pending",
        };

        updateBlocks((prev) => [...prev, hmBlock]);

        const pendingCall: PendingToolCall = {
          toolUseId: toolUse.id,
          sql: input.sql,
          reasoning: input.reasoning,
        };
        pendingRef.current = pendingCall;
        setPending(pendingCall);

        historyRef.current = trimHistory([
          ...historyRef.current,
          { role: "assistant", content: response.content },
        ]);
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
      historyRef.current = trimHistory([...historyRef.current, userMsg]);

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

    // Mark the pending block as cancelled (could be sql or heatmap)
    updateBlocks((prev) =>
      prev.map((b) =>
        (b.kind === "sql" || b.kind === "heatmap") && b.toolUseId === p.toolUseId
          ? { ...b, status: "error" as const, error: "Skipped — user changed parameters" }
          : b,
      ),
    );

    // Send a tool_result so Claude's history stays valid
    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user" as const,
        content: [{
          type: "tool_result" as const,
          tool_use_id: p.toolUseId,
          content: "Query cancelled — user changed parameters. Respond to their new data instead.",
        }],
      },
    ]);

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

    // Determine if this is a heatmap or sql block
    const isHeatmap = blocksRef.current.some(
      (b) => b.kind === "heatmap" && b.toolUseId === p.toolUseId,
    );

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;

    // Update the block to "running"
    const blockKind = isHeatmap ? "heatmap" : "sql";
    updateBlocks((prev) =>
      prev.map((b) =>
        b.kind === blockKind && b.toolUseId === p.toolUseId ? { ...b, status: "running" as const } : b,
      ),
    );

    let toolResultContent: string;

    try {
      const rows = await dbQuery(p.sql);

      if (isHeatmap) {
        // Parse rows into heatmap data: { label, values: { col: num } }
        const numericCols = rows.length > 0
          ? Object.keys(rows[0]).filter((k) => k !== "label" && typeof rows[0][k] === "number")
          : [];
        const hmData = rows.map((row) => ({
          label: String(row.label ?? ""),
          values: Object.fromEntries(numericCols.map((c) => [c, Number(row[c]) || 0])),
        }));
        toolResultContent = `Heatmap rendered: ${hmData.length} rows × ${numericCols.length} columns`;

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "heatmap" && b.toolUseId === p.toolUseId
              ? { ...b, status: "done" as const, data: hmData, columns: numericCols }
              : b,
          ),
        );
      } else {
        const resultJson = JSON.stringify(rows, null, 2);
        toolResultContent = resultJson;

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "sql" && b.toolUseId === p.toolUseId
              ? { ...b, status: "done" as const, result: resultJson }
              : b,
          ),
        );
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toolResultContent = `SQL error: ${errMsg}`;

      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === blockKind && b.toolUseId === p.toolUseId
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
    historyRef.current = trimHistory([...historyRef.current, toolResultMsg]);

    // Continue the loop — Claude may chain another tool call
    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);

      // If Claude responded with text (not another tool_use), collapse
      // the tool exchange out of history to save context tokens.
      if (response.stop_reason !== "tool_use") {
        const textParts = response.content
          .filter((b): b is ApiTextContent => b.type === "text")
          .map((b) => b.text);
        const label = isHeatmap ? "Showed heatmap" : `Ran SQL: ${p.sql.slice(0, 80)}...`;
        const summary = `[${label}]\n${textParts.join("\n")}`;

        historyRef.current = trimHistory([
          ...historyRef.current.slice(0, -3),
          { role: "assistant", content: [{ type: "text", text: summary }] },
        ]);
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

  /** Colleague feedback on a ggplot figure — thumbs up or down. */
  const feedbackPlot = useCallback(async (vote: "up" | "down") => {
    const p = pendingRef.current;
    if (!p) return;

    // Find the plot block to get the code
    const plotBlock = blocksRef.current.find(
      (b): b is import("./useAnalystAgent").PlotBlock =>
        b.kind === "plot" && b.toolUseId === p.toolUseId,
    );

    pendingRef.current = null;
    setPending(null);
    setProcessing(true);
    processingRef.current = true;

    let feedback: string;

    if (vote === "up" && plotBlock) {
      // Render the plot: run SQL → feed to WebR → capture PNG
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "plot" && b.toolUseId === p.toolUseId
            ? { ...b, status: "rendering" as const, feedback: vote }
            : b,
        ),
      );

      try {
        // Run the SQL to get the data
        const rows = await dbQuery(plotBlock.sql);

        // Render with WebR
        const { renderGgplot } = await import("./webr");
        const imageUrl = await renderGgplot(rows, plotBlock.code);

        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === p.toolUseId
              ? { ...b, status: "done" as const, imageUrl }
              : b,
          ),
        );
        feedback = "Colleague: Good figure — this belongs in the paper. The plot rendered successfully. Keep going.";
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        updateBlocks((prev) =>
          prev.map((b) =>
            b.kind === "plot" && b.toolUseId === p.toolUseId
              ? { ...b, status: "error" as const, error: errMsg }
              : b,
          ),
        );
        feedback = `Colleague: Liked the idea but the plot failed to render: ${errMsg}. Try simplifying.`;
      }
    } else {
      updateBlocks((prev) =>
        prev.map((b) =>
          b.kind === "plot" && b.toolUseId === p.toolUseId
            ? { ...b, status: "done" as const, feedback: vote }
            : b,
        ),
      );
      feedback = "Colleague: This doesn't quite work yet. Try a different angle or different data.";
    }

    historyRef.current = trimHistory([
      ...historyRef.current,
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: p.toolUseId, content: feedback }],
      },
    ]);

    try {
      const response = await callClaude(historyRef.current);
      await processResponse(response);
    } catch (err) {
      console.error("Analyst agent error after plot feedback:", err);
      updateBlocks((prev) => [
        ...prev,
        { kind: "text", content: `Error: ${err instanceof Error ? err.message : String(err)}` },
      ]);
    }

    processingRef.current = false;
    setProcessing(false);
    drainQueue();
  }, [callClaude, processResponse, updateBlocks, drainQueue]);

  const setApiKey = useCallback((key: string) => {
    apiKeyRef.current = key;
    setNeedsKey(false);
  }, []);

  return { blocks, pending, processing, needsKey, send, approveTool, feedbackPlot, setApiKey };
}
