# NurtureBioDemo

Interactive multi-omics explorer for the Son et al. 2023 dog epigenome dataset. An AI analyst agent queries expression, chromatin, super enhancer, and methylation data across 11 tissues, generates publication-quality R figures, and narrates findings like a genomics postdoc.

## Architecture

```
Browser (React + Vite)
  └─ useAnalystAgent hook
       ├─ Claude API (streaming SSE)
       ├─ Tool handler registry
       ├─ History sanitizer (pure functional pipeline)
       └─ Illustrator agent (stateless, one-shot)

Express server (server.js)
  ├─ DuckDB in-memory (17 parquet tables + derived views)
  ├─ /api/query — SQL endpoint
  ├─ /api/rstat — R execution (Rscript subprocess)
  └─ /api/claude/v1/messages — Anthropic proxy
```

### Agent loop

The analyst agent runs an agentic loop: send messages to Claude, receive tool calls, execute them, feed results back. The loop pauses for human approval on SQL queries and figure votes.

**Tool handler registry** (`src/lib/agent/handlers/`) — each tool is a self-contained file implementing one of three handler types:

| Type | Behavior | Tools |
|------|----------|-------|
| `auto` | Execute immediately, return result | `write_note`, `read_notes` |
| `gated` | Show to user, wait for approval | `run_sql`, `run_r`, `show_heatmap` |
| `vote` | Execute, show result, wait for up/down vote | `request_figure` |

Adding a tool = one file + one registry import.

**Illustrator agent** — a stateless one-shot Claude call that receives a data sample + biological description and returns R code for a publication-quality figure. Can reject trivial requests. Output is rendered server-side via Rscript.

### History sanitizer

The Anthropic API enforces a strict state machine: messages must alternate user/assistant, every `tool_use` must have an immediately following `tool_result`. The sanitizer (`src/lib/agent/historySanitizer.ts`) is a pure function that enforces these invariants deterministically:

1. **Forward pass** — pairs each assistant `tool_use` with its `tool_result`, injects synthetic results for orphans, strips dangling `tool_result` blocks, merges consecutive same-role messages
2. **Safe trim** — walks backward from the target cut point to find a boundary that doesn't sever a tool pair
3. **Force start** — ensures the payload begins with a user message

The sanitizer runs on every state mutation (`appendToHistory`) and again as a pre-flight check before every API call. Console warnings prefixed `[HistorySanitizer]` fire whenever the pipeline actively repairs the history.

## Data

Son et al. 2023 integrative mapping of the dog epigenome across 11 tissues:

- **Expression**: 24K genes, FPKM per tissue (wide + long form)
- **Chromatin**: 13-state ChromHMM model, 4.8M BED segments
- **Super enhancers**: 26K regions across tissues
- **Methylation**: 1.5M regions (CMR/tsDMR, no per-tissue stratification)
- **Pre-computed overlaps**: gene-enhancer, gene-chromatin, enhancer-chromatin joins

See [docs/guidebook.md](docs/guidebook.md) for full schema documentation.

## Setup

```bash
npm install
npm run dev        # Vite dev server (frontend only, no R/DuckDB)
```

### Production (with R + DuckDB)

```bash
npm run build
npm start          # Express server on port 3000
```

Or via Docker:

```bash
docker build -t nurturebio-demo .
docker run -p 3000:3000 nurturebio-demo
```

The Docker image installs R with tidyverse, pheatmap, ggrepel, ggridges, viridis, ggpubr, and ggsignif. R package installation is cached in its own layer (~15 min first build, instant thereafter).

### Environment

Requires an Anthropic API key. The app accepts it via:
- `x-anthropic-key` header on API requests (set in the UI when prompted)
- Server-side proxy at `/api/claude/v1/messages`

## Project structure

```
server.js                          Express + DuckDB + R execution
src/
  lib/
    agent/
      useAnalystAgent.ts           React hook — agentic loop
      historySanitizer.ts          Pure functional history pipeline
      handlers/                    Tool handler registry
        run-sql.ts                 SQL execution (gated)
        run-r.ts                   R statistical analysis (gated)
        request-figure.ts          Illustrator → R rendering (vote)
        show-heatmap.ts            Gene×tissue heatmap (gated)
        write-note.ts              Lab notebook (auto)
        read-notes.ts              Read notebook (auto)
        registry.ts                Handler map
        types.ts                   ToolHandler + ToolContext types
      prompts.ts                   System prompts (analyst + illustrator)
      tools.ts                     Anthropic tool definitions
      types.ts                     API + block type definitions
      utils.ts                     Query summarization, error formatting
    db.ts                          DuckDB client
  components/
    AdvisorPanel.tsx               Agent UI (blocks, approval, voting)
  data/
    study.ts                       Tissue codes, names, colors
docs/
  guidebook.md                     Full data schema documentation
public/
  data/*.parquet                   17 source parquet files
```
