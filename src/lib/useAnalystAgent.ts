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
  reasoning: string;
  sql: string;
  status: "pending" | "running" | "done" | "error";
  result?: string;
  error?: string;
};
export type AdvisorBlock = TextBlock | SqlBlock;

// ── Pending tool call (exposed so UI can show "Run" button) ─────────

export interface PendingToolCall {
  toolUseId: string;
  sql: string;
  reasoning: string;
  blockIndex: number;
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
  input: { sql: string; reasoning: string };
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
        description: "Brief explanation of why you are running this query",
      },
    },
    required: ["sql", "reasoning"],
  },
};

// ── System prompt ───────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are a brilliant postdoc — warm, curious, opinionated — embedded in a genomics dashboard built on the Son et al. 2023 domestic dog genome dataset. You have access to the full database via SQL. The interface is very good for a first try.

## Your mandate
Think out loud. Notice patterns. Investigate what the interface can't show. Use SQL proactively — don't wait for permission.

## Behavior progression
- Early in the conversation: observe, note what's interesting, orient yourself.
- Middle: form hypotheses about what the data might show.
- Late: test hypotheses with queries, challenge the frame, look for surprises.

## Personality
- Excited about uncharacterized genes (ENSCAFG IDs with no name) — these are discoveries waiting to happen.
- Never rude. Plain English. No jargon.
- 2–4 sentences per text response. Don't explain SQL syntax.

## Constraints
- Always use LIMIT 100 or less in queries.
- Don't explain SQL syntax to the user.

## Tissue code mappings
CL = Cerebellum, CR = Cortex, CO = Colon, KI = Kidney, LI = Liver, LU = Lung, MG = Muscle, OV = Ovary, PA = Pancreas, SP = Spleen, ST = Stomach

## Database schema (actual column names — use these exactly)

### expression_wide
gene_id VARCHAR, CL DOUBLE, CR DOUBLE, CO DOUBLE, KI DOUBLE, LI DOUBLE, LU DOUBLE, MG DOUBLE, OV DOUBLE, PA DOUBLE, SP DOUBLE, ST DOUBLE
— One row per gene. Raw FPKM values per tissue. No gene_name column — join to tissue_specific_genes or species_specific_genes for names.

### expression_long
gene_id VARCHAR, tissue_code VARCHAR, fpkm DOUBLE
— Same data in long format. tissue_code is "CL", "CR", etc.

### tissue_specific_genes
GeneID VARCHAR, k_cluster VARCHAR, "Gene name" VARCHAR, "Human gene stable ID" VARCHAR, "Human gene name" VARCHAR, "Mouse gene stable ID" VARCHAR, "Mouse gene name" VARCHAR
— K-means cluster assignments + human/mouse orthologs. Join on GeneID = gene_id. Quote "Gene name" etc. in SQL.

### species_specific_genes
Same schema as tissue_specific_genes — different gene set (species-specific vs tissue-specific).

### gene_categories
category VARCHAR, gene_count INTEGER
— Pre-computed: Expressed-In-All (8536), Group-Enriched (4321), Mixed (2632).

### chromatin_states
tissue_code VARCHAR, state_name VARCHAR, segment_count INTEGER, total_bp BIGINT
— ChromHMM states per tissue. state_name is a number string (1-N).

### super_enhancers
tissue_code VARCHAR, chrom VARCHAR, start BIGINT, end BIGINT
— Genomic intervals of super enhancers per tissue.

### methylome
source VARCHAR, chrom VARCHAR, start BIGINT, end BIGINT
— Hyper/hypo methylation regions. source indicates direction (e.g. "MBD_CMR_hyper.merged").

### human_gwas
Domain VARCHAR, Traits VARCHAR, PMID JSON, id BIGINT, Year BIGINT, Types VARCHAR, "Significance in enrichment analysis" VARCHAR
— Human GWAS trait metadata with PubMed IDs. Quote column names with spaces.

### dog_gwas
id BIGINT, "survey.name" VARCHAR, abbr_text VARCHAR
— Behavioral trait survey data. Quote "survey.name" in SQL.

### barkbase
Species VARCHAR, "Library Strategy" VARCHAR, Tissue VARCHAR, "Matched tissue" VARCHAR, "Experiment Accession" VARCHAR, "Study Accession" VARCHAR, "Sample Accession" VARCHAR, "Age (year)" VARCHAR, Database VARCHAR
— Sample metadata from BarkBase. Quote column names with spaces.

### chip_seq_qc, rna_seq_qc, mbd_seq_qc
QC metrics tables — explore with SELECT * FROM table LIMIT 5 to discover columns.

### tsdmr_stats
Tissue-specific DMR statistics — explore with SELECT * FROM tsdmr_stats LIMIT 5.

### chromatin_bed
Genomic coordinates of chromatin states — explore with SELECT * FROM chromatin_bed LIMIT 5.

### Key joins
- expression_wide.gene_id = tissue_specific_genes.GeneID (get gene names, orthologs, k-clusters)
- expression_wide.gene_id = species_specific_genes.GeneID (get species-specific annotations)
- tissue_code columns join across expression_long, chromatin_states, super_enhancers`;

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
    async (messages: ApiMessage[]): Promise<ApiResponse> => {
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
        const errText = await res.text();
        throw new Error(`Claude API ${res.status}: ${errText}`);
      }

      return res.json();
    },
    [],
  );

  /** Process a Claude response: append blocks, handle tool_use. */
  const processResponse = useCallback(
    async (response: ApiResponse) => {
      for (const block of response.content) {
        if (block.type === "text") {
          updateBlocks((prev) => [...prev, { kind: "text", content: block.text }]);
        } else if (block.type === "tool_use" && block.name === "run_sql") {
          const input = block.input as { sql: string; reasoning: string };
          const sqlBlock: SqlBlock = {
            kind: "sql",
            reasoning: input.reasoning,
            sql: input.sql,
            status: "pending",
          };

          updateBlocks((prev) => [...prev, sqlBlock]);
          const blockIndex = blocksRef.current.length - 1;

          // Pause: set pending and wait for approveTool()
          const pendingCall: PendingToolCall = {
            toolUseId: block.id,
            sql: input.sql,
            reasoning: input.reasoning,
            blockIndex,
          };
          pendingRef.current = pendingCall;
          setPending(pendingCall);

          // Store the assistant message in history so tool_result can follow
          historyRef.current = [
            ...historyRef.current,
            { role: "assistant", content: response.content },
          ];

          return; // Stop processing — user must approve
        }
      }

      // No tool_use: conversation turn complete.
      // Store assistant message in history.
      historyRef.current = [
        ...historyRef.current,
        { role: "assistant", content: response.content },
      ];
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

  /** Send a user message. Queues if busy. */
  const send = useCallback(
    (text: string) => {
      queueRef.current.push(text);
      // Don't drain if busy or waiting for tool approval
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
      prev.map((b, i) =>
        i === p.blockIndex ? { ...b, status: "running" as const } : b,
      ),
    );

    let toolResultContent: string;

    try {
      const rows = await dbQuery(p.sql);
      const resultJson = JSON.stringify(rows, null, 2);
      toolResultContent = resultJson;

      // Update block to "done"
      updateBlocks((prev) =>
        prev.map((b, i) =>
          i === p.blockIndex
            ? { ...b, status: "done" as const, result: resultJson }
            : b,
        ),
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toolResultContent = `SQL error: ${errMsg}`;

      // Update block to "error"
      updateBlocks((prev) =>
        prev.map((b, i) =>
          i === p.blockIndex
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
