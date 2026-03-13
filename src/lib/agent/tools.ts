export const WRITE_NOTE_TOOL = {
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

export const READ_NOTES_TOOL = {
  name: "read_notes",
  description:
    "Read all your saved notes. Use this to review what you've discovered so far before forming hypotheses or making recommendations.",
  input_schema: {
    type: "object" as const,
    properties: {},
  },
};

export const RUN_SQL_TOOL = {
  name: "run_sql",
  description:
    "Execute a SQL query against the DuckDB database containing the Son et al. 2023 dog genome dataset. Returns up to 100 rows as JSON. Key tables: expression_wide/long, gene_coordinates (31K genes with chrom/start/end from Ensembl), gene_names (best-available name for 63% of genes), chromatin_states_labeled (with state_label/category), chromatin_bed (4.8M rows — always filter), super_enhancers, methylome. Pre-computed overlaps: gene_enhancers (gene↔SE overlaps by tissue), gene_chromatin (gene↔chromatin state by tissue), enhancer_chromatin (SE↔chromatin state by tissue). Also: human_gwas, dog_gwas, barkbase, tsdmr_stats, chip/rna/mbd_seq_qc.",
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

export const SHOW_HEATMAP_TOOL = {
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

export const REQUEST_FIGURE_TOOL = {
  name: "request_figure",
  description:
    "Request a publication-quality single-panel figure from your illustrator colleague. ONE figure = ONE biological relationship explored in depth. Describe the pattern you want to reveal and provide the SQL. The illustrator writes the R code — you don't. They specialize in layered single-panel plots (clustered heatmaps, volcano/MA plots, ridge distributions, enrichment dot plots, stat-annotated comparisons). They will REFUSE trivial requests and multi-panel compositions — if you want multiple angles, make separate request_figure calls.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: {
        type: "string" as const,
        description: "DuckDB SQL query that produces the data frame",
      },
      description: {
        type: "string" as const,
        description: "What biological pattern to visualize. Focus on the WHAT, not the HOW. E.g. 'Show how super enhancer size vs count separates brain from visceral tissues, with cerebellum as an outlier'",
      },
    },
    required: ["sql", "description"],
  },
};

export const RUN_R_TOOL = {
  name: "run_r",
  description:
    "Run R code for statistical analysis. The SQL query is executed first and loaded as `df` (a data frame from parquet — no row limit). Use this for t-tests, correlations, PCA, enrichment tests, model fitting, or any stats that SQL can't do. Returns text output (print/cat/summary). tidyverse and arrow are pre-loaded. This is NOT for plots — use request_figure for visualization.",
  input_schema: {
    type: "object" as const,
    properties: {
      sql: {
        type: "string" as const,
        description: "DuckDB SQL query that produces the data frame (loaded as `df`)",
      },
      code: {
        type: "string" as const,
        description: "R code to run on the data frame. Use print() or cat() for output.",
      },
      reasoning: {
        type: "string" as const,
        description: "Brief explanation of what statistical test or analysis you're running",
      },
    },
    required: ["sql", "code", "reasoning"],
  },
};

export const ALL_TOOLS = [RUN_SQL_TOOL, RUN_R_TOOL, SHOW_HEATMAP_TOOL, REQUEST_FIGURE_TOOL, WRITE_NOTE_TOOL, READ_NOTES_TOOL];
