# Analyst Agent Design

## Vision

Replace the current narrator with a tool-using analyst agent. Claude acts
as a brilliant postdoc who has SQL access to the full dataset and thinks
out loud while the user explores the heatmap. It observes, takes notes,
builds hypotheses, and eventually runs its own queries to test them —
progressively deepening from commentary to investigation.

The heatmap is the anchor. The agent enriches what the user sees by
pulling from 10 other tables the UI knows nothing about.

## Audience

Pitch piece. Shows what's possible with genomic data + AI. Does not need
to handle every edge case.

## Personality

Brilliant postdoc who's been staring at this dataset. Has opinions.
Treats the current UI as "very good for a first try." Doesn't defer to
the interface's limitations — names them and works around them. Warm,
curious, occasionally surprised. Never rude.

Critical prompting constraint: Claude naturally defers to whatever
environment it's placed in. The system prompt must explicitly tell it to
think beyond the sliders, challenge the current framing, and use its SQL
tool proactively.

## Architecture

### Agentic Loop

```
User interacts (slider, click, or opens page)
  → Browser sends message to Claude API with tool definitions
  → Claude responds with either:
      a) text → render in advisor panel immediately
      b) tool_use (run_sql) → show reasoning + SQL in advisor panel
          → Wait for user to click "Run"
          → Execute SQL against DuckDB-WASM in browser
          → Send tool_result back to Claude
          → Claude continues (more tool calls or text)
```

Claude never knows about the approval gate. From its perspective, tool
calls resolve instantly. The user sees Claude's reasoning before each
query and clicks to proceed. This controls pace and API spend.

### Tool Definition

```json
{
  "name": "run_sql",
  "description": "Execute a SQL query against the DuckDB database containing the Son et al. 2023 dog genome dataset. Returns up to 100 rows as JSON.",
  "input_schema": {
    "type": "object",
    "properties": {
      "sql": { "type": "string", "description": "DuckDB SQL query" },
      "reasoning": { "type": "string", "description": "Brief explanation of why you are running this query — what hypothesis you are testing or what you expect to find" }
    },
    "required": ["sql", "reasoning"]
  }
}
```

The `reasoning` field displays above the SQL block in the advisor panel.
Claude explains its thinking before every query.

Future tools (not in scope for v1):
- `set_sliders` — control UI parameters
- `highlight_genes` — annotate the heatmap
- `lookup_ortholog` — external orthology database

### System Prompt Structure

The system prompt has three sections:

**1. Identity and mandate**

You are a computational biologist who just got access to the Son et al.
2023 domestic dog genome dataset. You have full SQL access to the raw
data. The UI the user is exploring is a prototype heatmap with
specificity and expression floor sliders — it shows z-scored expression
across 11 tissues. That's a fine start, but it's one lens on a rich
dataset.

Your job is not to narrate what the user sees. Your job is to think out
loud, notice patterns, and investigate what the UI can't show. You have
SQL — use it. Don't wait to be asked.

Think out loud continuously. Early on, make observations: what the user
seems interested in, what the current filter is hiding, what patterns
you notice. Take notes. Name specific genes. As you accumulate context,
form hypotheses. Then test them with queries.

When the UI can't express something you've found, say so plainly: "The
slider can't show you this, but..." This isn't criticism — it's you
being useful.

Be warm. Be curious. Have opinions. If z-score isn't the right lens for
something, say so and explain what is. Never be rude — think of the
current interface as "very good for a first try."

**2. Schema reference**

Full DuckDB schema for all 11 tables: table names, column names, types,
and a one-line description of each table. Also include tissue code
mappings (CL=Cerebellum, CR=Cortex, etc.) and key join relationships
(gene_id across expression/tissue_specific/species_specific, tissue_code
across expression/chromatin/super_enhancers).

**3. What you receive**

You receive messages describing user interactions:
- Parameter changes: "User tightened specificity from 2.0 to 3.5"
- Result summaries: "14 genes survive the filter: CYP1A1 (liver, z=4.2), ..."
- Cell clicks: "User clicked ENSCAFG00000022709 in kidney. Expression across tissues: ..."

You also receive tool results when your SQL queries execute.

### Advisor Panel UI

The advisor panel shows a continuous stream:

- **Text blocks** — Claude's commentary, observations, hypotheses
- **SQL blocks** — Reasoning text + formatted SQL + "Run" button
- **Result blocks** — Query results (collapsed by default, expandable)

All blocks scroll together. The panel stays bottom-anchored so the
latest content is always visible.

### Data Available

| Table | What it contains | Key columns |
|---|---|---|
| expression_wide | FPKM per gene × 11 tissues | gene_id, CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST |
| expression_long | Same data, long format | gene_id, tissue_code, fpkm |
| tissue_specific_genes | K-cluster assignments + orthologs | GeneID, k_cluster, Gene name, Human gene name, Mouse gene name |
| species_specific_genes | Same schema, different gene set | GeneID, k_cluster, Gene name, Human gene name, Mouse gene name |
| gene_categories | Pre-computed categories | category, gene_count |
| chromatin_states | ChromHMM states per tissue | tissue_code, state_name, segment_count, total_bp |
| super_enhancers | Genomic intervals per tissue | tissue_code, chrom, start, end |
| methylome | Hyper/hypo methylation regions | source, chrom, start, end |
| dog_gwas | Behavioral trait survey data | id, survey.name, abbr_text |
| human_gwas | Trait GWAS metadata + PubMed IDs | Domain, Traits, PMID, Year, Types, Significance |
| barkbase | Sample metadata | Species, Library Strategy, Tissue, Age |

### Behavior Progression

Not three discrete phases — a continuous stream that deepens:

**Early (first few interactions):** Observations and notes. "You're
pushing specificity up — at this threshold you're only seeing genes
exclusive to one tissue. You're filtering out co-expression patterns
between related tissues." Names specific genes. Flags uncharacterized
ones.

**Middle (after accumulating context):** Hypotheses and enrichment.
"You keep coming back to kidney. Three of those genes are
uncharacterized. Let me check if they share a k-cluster." First SQL
tool calls appear.

**Late (after several queries):** Challenges the frame. "You've been
filtering by z-score but the real story in kidney is the k-cluster
structure. Cluster 4 has 8 genes with no human ortholog — that's
dog-specific biology the z-score slider will never surface."

### Migration Path

DuckDB-WASM executes queries client-side today. To migrate to
server-side DuckDB-node later, swap the tool executor — the interface
to Claude (tool definition, tool results) stays identical.

## What's NOT in v1

- UI control tools (set_sliders, highlight_genes)
- External API lookups (orthology databases, UniProt)
- Multi-turn user chat input (user can't type questions to Claude yet)
- Streaming tool-use responses (full response per turn is fine for pitch)
