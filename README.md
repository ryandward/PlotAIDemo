# NurtureBioDemo

Interactive multi-omics explorer for the Son et al. 2023 dog epigenome dataset. An AI analyst agent queries expression, chromatin, super enhancer, and methylation data across 11 tissues, generates publication-quality R figures, and narrates findings like a genomics postdoc.

## Architecture

```
Browser (React + Vite)
  └─ useAnalystAgent hook
       ├─ Claude API (streaming SSE)
       ├─ Tool handler registry
       ├─ History sanitizer (pre-flight only)
       └─ Illustrator agent (stateless, one-shot)

Express server (server.js)
  ├─ DuckDB in-memory (17 parquet tables + derived views)
  ├─ /api/query — SQL endpoint
  ├─ /api/rstat — R execution (Rscript subprocess)
  ├─ /api/r-packages — installed R package list (from r-packages.txt)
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

**Illustrator agent** — a stateless one-shot Claude call that receives a data sample + biological description and returns R code for a publication-quality figure. Can reject trivial requests. The available R package list is fetched from `/api/r-packages` and injected into the illustrator prompt dynamically. Output is rendered server-side via Rscript.

### History sanitizer

The Anthropic API enforces a strict state machine: messages must alternate user/assistant, every `tool_use` must have an immediately following `tool_result`. The sanitizer (`src/lib/agent/historySanitizer.ts`) is a pure function that enforces these invariants deterministically:

1. **Forward pass** — pairs each assistant `tool_use` with its `tool_result`, injects synthetic results for orphans, strips dangling `tool_result` blocks, merges consecutive same-role messages
2. **Safe trim** — walks backward from the target cut point to find a boundary that doesn't sever a tool pair (max 80 messages)
3. **Force start** — ensures the payload begins with a user message

**The sanitizer runs only as a pre-flight in `callClaude`, never on state mutations.** Raw history (`useState`) is the source of truth and intentionally contains intermediate states (e.g. pending tool approval with trailing `tool_use` and no `tool_result` yet). The ref (`messagesRef`) is updated synchronously outside React's state updater to prevent race conditions. Console warnings prefixed `[HistorySanitizer]` fire whenever the pipeline actively repairs the history.

The sanitizer has a test suite (`historySanitizer.test.ts`, 26 tests) covering alternation, tool pairing, orphan handling, the gated approval flow, trimming safety, purity, and edge cases.

### Session initialization

On the first message of a session, context is prepended to the user's message in the history array (not the system prompt). If no prior notes exist: `"Session initialized. No prior data exists."`. If notes exist from a resumed session: the findings are included inline. The system prompt remains static — it defines persona and rules, not runtime state.

## R packages

R packages are managed through a single source of truth: `r-packages.txt` (one package per line).

- **Docker build**: `install-r-packages.R` reads the file, installs from Posit Package Manager (pre-compiled binaries for Debian bookworm), and fails the build if any package is missing.
- **Server**: reads `r-packages.txt` at startup to generate `library()` blocks for R scripts. Serves the list at `GET /api/r-packages`.
- **Client**: fetches `/api/r-packages` once on mount and passes the list to `buildIllustratorPrompt()`.

To add a package: add a line to `r-packages.txt`, rebuild.

## Docker

Three-stage build:

| Stage | Purpose | Rebuilds when |
|-------|---------|---------------|
| `r-env` | apt + R + packages from Posit PPM | `r-packages.txt` changes |
| `builder` | `npm ci` + `vite build` | Source code changes |
| Production | Extends `r-env`, adds node deps + dist + data | Any code change |

The `r-env` stage is isolated — code-only pushes never trigger an R rebuild. Pre-compiled binaries from Posit Package Manager eliminate source compilation entirely.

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
npm test           # Run sanitizer test suite
npm run test:watch # Watch mode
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

### Environment

Requires an Anthropic API key. The app accepts it via:
- `ANTHROPIC_API_KEY` environment variable on the server
- `x-anthropic-key` header on API requests (set in the UI when prompted)

## Project structure

```
server.js                          Express + DuckDB + R execution
r-packages.txt                     R package list (single source of truth)
install-r-packages.R               Docker R install script (with verification)
Dockerfile                         Three-stage build (r-env, builder, production)
src/
  lib/
    agent/
      useAnalystAgent.ts           React hook — agentic loop + state machine
      historySanitizer.ts          Pure functional history pipeline
      historySanitizer.test.ts     26 invariant tests (vitest)
      handlers/                    Tool handler registry
        run-sql.ts                 SQL execution (gated)
        run-r.ts                   R statistical analysis (gated)
        request-figure.ts          Illustrator → R rendering (vote)
        show-heatmap.ts            Gene×tissue heatmap (gated)
        write-note.ts              Lab notebook (auto)
        read-notes.ts              Read notebook (auto)
        registry.ts                Handler map
        types.ts                   ToolHandler + ToolContext types
      prompts.ts                   System prompt (static) + illustrator builder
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
