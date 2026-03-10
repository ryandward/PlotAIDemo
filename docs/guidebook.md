# NurtureBioDemo — Data Guidebook

How raw Son et al. 2023 data gets from parquet into DuckDB views the analyst agent can query.

---

## 1. Data Pipeline Overview

```
public/data/*.parquet  →  server.js (DuckDB in-memory)  →  /api/query  →  agent SQL
         17 files            views + lookup tables            JSON rows      Claude
```

Server startup (`getDuckDB()`) loads all 17 parquet files as views, creates derived views, and injects a `chromatin_labels` lookup table. The agent issues SQL via `run_sql` tool → hits `/api/query` → gets JSON rows back.

---

## 2. Raw Parquet Tables

### Expression (the core layer)

| Table | Rows | Shape | Key Columns |
|-------|------|-------|-------------|
| `expression_wide` | 24,644 | gene × tissue matrix | `gene_id`, then 11 FPKM columns: CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST |
| `expression_long` | 271,084 | normalized long form | `gene_id`, `tissue_code`, `fpkm` |
| `tissues` | 11 | lookup | `tissue_code`, `tissue_name` |

Tissue codes: CL=Cerebellum, CR=Cortex, CO=Colon, KI=Kidney, LI=Liver, LU=Lung, MG=Muscle, OV=Ovary, PA=Pancreas, SP=Spleen, ST=Stomach.

### Gene Annotations & Coordinates

| Table | Rows | Key Columns | Notes |
|-------|------|-------------|-------|
| `gene_coordinates` | 30,951 | `gene_id`, `chrom`, `gene_start`, `gene_end`, `strand`, `gene_name`, `biotype` | From Ensembl CanFam3.1 r104 GTF |
| `gene_names` | 30,951 | `gene_id`, `chrom`, `gene_start`, `gene_end`, `gene_name`, `human_gene_name`, `k_cluster`, `biotype` | Best-available name (GTF + paper annotations merged) |
| `gene_annotations` | 5,780 | `GeneID`, `k_cluster`, `"Gene name"`, `"Human gene name"`, `source` | Paper's tissue- + species-specific genes only |
| `tissue_specific_genes` | 2,410 | `GeneID`, `k_cluster`, `"Gene name"`, `"Human gene name"` | Raw paper table |
| `species_specific_genes` | 3,370 | same schema | Raw paper table |
| `gene_categories` | 6 | `category`, `gene_count` | |

**Name coverage**: 15,452 of 24,644 expression genes (63%) now have names via the Ensembl GTF, up from 23% with the paper's annotations alone. Use `gene_names` for the best-available name.

### Genomic Coordinates (range-queryable)

| Table | Rows | Columns | Notes |
|-------|------|---------|-------|
| `gene_coordinates` | 30,951 | `gene_id`, `chrom`, `gene_start`, `gene_end`, `strand`, `gene_name`, `biotype` | All Ensembl genes |
| `super_enhancers` | 26,783 | `tissue_code`, `chrom`, `start_bp`, `end_bp` | Filtered: `tissue_code != 'Domain'` (header leak) |
| `chromatin_bed` | 4,860,145 | `tissue_code`, `chrom`, `start_bp`, `end_bp`, `state_name`, `state_label`, `state_category` | Largest table. Always use WHERE clauses. |
| `methylome` | 1,564,925 | `source`, `chrom`, `start_bp`, `end_bp` | **No tissue_code** — cannot stratify by tissue |

### Regulatory Summaries (aggregated, no coordinates)

| Table | Rows | Key Columns |
|-------|------|-------------|
| `chromatin_states` | 143 | `tissue_code`, `state_name` (1-13), `segment_count`, `total_bp` |
| `tsdmr_stats` | 14 | `tissue_code`, `hyper_100bp`, `hypo_100bp`, `total` |

### QC & External

| Table | Rows | Purpose |
|-------|------|---------|
| `chip_seq_qc` | 131 | ChIP-seq quality metrics |
| `rna_seq_qc` | 22 | RNA-seq quality metrics |
| `mbd_seq_qc` | 33 | MBD-seq quality metrics |
| `human_gwas` | 49 | Human trait associations |
| `dog_gwas` | 122 | Dog behavioral trait associations |
| `barkbase` | 65 | Public dog RNA-seq samples |

---

## 3. Chromatin State Labels

ChromHMM states in the database are numbered 1-13. The `chromatin_labels` lookup table (injected at startup, from Son et al. Fig 4A) provides functional meaning:

| # | Label | Full Name | Category |
|---|-------|-----------|----------|
| 1 | TssA | Active TSS | Promoter |
| 2 | TssWk | Weak TSS | Promoter |
| 3 | TssAFlnk1 | Flanking Active TSS 1 | Promoter |
| 4 | TssAFlnk2 | Flanking Active TSS 2 | Promoter |
| 5 | EnhA | Active Enhancer | Enhancer |
| 6 | EnhWk | Weak Enhancer | Enhancer |
| 7 | EnhPd | Poised Enhancer | Enhancer |
| 8 | TssEnhBiv | Bivalent TSS/Enhancer | Bivalent |
| 9 | ReprP | Repressed Polycomb | Repressive |
| 10 | Repr | Repressed | Repressive |
| 11 | ZNF/Rpts | ZNF Genes & Repeats | Other |
| 12 | Het | Heterochromatin | Other |
| 13 | Quies | Quiescent/Low | Other |

Pre-joined views:
- `chromatin_states_labeled` — `chromatin_states` + labels (143 rows, fast)
- `chromatin_bed` — raw BED + labels (4.8M rows, always filter)
- `chromatin_labels` — standalone lookup (13 rows)

---

## 4. Derived Views (computed at startup)

### `gene_annotations`
Union of `tissue_specific_genes` and `species_specific_genes` with a `source` column ('tissue' or 'species').

### `gene_specificity`
Per-gene tissue specificity using z-scores. Filters out noise (max FPKM < 1).

| Column | Meaning |
|--------|---------|
| `gene_id`, `tissue_code`, `fpkm` | raw expression |
| `tissue_rank` | rank of this tissue for this gene (1 = highest) |
| `max_fpkm`, `mean_fpkm` | cross-tissue stats |
| `z_score` | how far above/below this gene's mean (per-gene, not per-tissue) |
| `fraction_of_max` | fpkm / max_fpkm — 1.0 in top tissue |

### `tissue_distributions`
One row per tissue — expression landscape at a glance.

| Column | Meaning |
|--------|---------|
| `n_genes` | genes with any expression |
| `median_fpkm`, `q25`, `q75` | distribution shape |
| `p90`, `p95`, `p99` | tail behavior |
| `mean_fpkm`, `max_fpkm` | upper bounds |

### `gene_percentiles`
Where does each gene sit in its tissue's expression distribution? `percentile` is 0–1.

### `tissue_regulatory_landscape`
One row per tissue — multi-omics regulatory profile.

| Column | Source |
|--------|--------|
| `se_count`, `avg_se_bp`, `total_se_bp` | super_enhancers |
| `hyper_dmrs`, `hypo_dmrs` | tsdmr_stats |
| `n_states`, `total_chromatin_bp` | chromatin_states |
| `median_fpkm`, `q25`, `q75`, `p99` | tissue_distributions |

---

## 5. Pre-Computed Overlap Views

These views do the heavy-lifting range joins at server startup so the agent can query cross-layer relationships with simple SQL.

### `gene_names`
Best-available gene name for every gene in the GTF. Merges Ensembl GTF names with the paper's annotations (COALESCE priority: paper name > GTF name). Also includes `human_gene_name`, `k_cluster`, `biotype`, and coordinates.

### `gene_enhancers`
Which super enhancers overlap each gene locus? One row per gene×tissue×SE overlap.

| Column | Meaning |
|--------|---------|
| `gene_id`, `gene_name` | gene identity |
| `tissue_code` | which tissue this SE is active in |
| `se_start`, `se_end`, `se_size_bp` | super enhancer coordinates and size |
| `overlap_bp` | how many bp of overlap between gene and SE |

~20K rows. Example: "which liver genes have the largest super enhancers?"

### `gene_chromatin`
What chromatin state covers each gene locus? One row per gene×tissue×state, with `overlap_bp` summed across all segments of that state.

| Column | Meaning |
|--------|---------|
| `gene_id`, `gene_name` | gene identity |
| `tissue_code` | tissue |
| `state_label`, `state_category` | ChromHMM state (e.g. "EnhA", "Enhancer") |
| `overlap_bp` | total bp of this state overlapping the gene |

Example: "which genes in cerebellum have bivalent promoters?"

### `enhancer_chromatin`
What chromatin states make up each super enhancer? One row per SE×state.

| Column | Meaning |
|--------|---------|
| `tissue_code` | tissue |
| `se_start`, `se_end` | super enhancer coordinates |
| `state_label`, `state_category` | ChromHMM state |
| `overlap_bp` | bp of this state within the SE |

Example: "are cerebellum SEs enriched for active vs poised enhancer states compared to cortex?"

---

## 6. Data Gaps & Limitations

| Gap | Impact | Workaround |
|-----|--------|------------|
| Methylome has no `tissue_code` | Cannot ask "methylated in liver but not kidney" | `source` column distinguishes CMR/tsDMR types only |
| 37% genes still unnamed | Some gene lists will have IDs | Use `gene_names` view; favor distributions for unnamed genes |
| chromatin_bed is 4.8M rows | Unfiltered scans are slow | Always use `WHERE tissue_code = 'X'` and/or `chrom = 'chrN'` |
| No gene-methylome overlap view | Cannot ask "which genes overlap DMRs?" | Methylome lacks tissue_code, making gene overlaps less useful |

---

## 7. Converting Genomic Formats to Parquet

Parquet gives you columnar compression, predicate pushdown, and direct DuckDB queries — no loading step, no custom parsers. Here's how to convert common genomic formats.

### GTF/GFF → Parquet

GTF is tab-separated with a free-text attributes column (key-value pairs in column 9). The trick is parsing that attributes string.

```python
#!/usr/bin/env python3
"""Convert any Ensembl GTF to gene-level parquet."""
import gzip, re, pyarrow as pa, duckdb

def parse_gtf(path, feature_type="gene"):
    """Parse GTF, extracting rows of a given feature type."""
    rows = []
    opener = gzip.open if path.endswith(".gz") else open
    with opener(path, "rt") as f:
        for line in f:
            if line.startswith("#"):
                continue
            parts = line.strip().split("\t")
            if len(parts) < 9 or parts[2] != feature_type:
                continue

            attrs = parts[8]
            def attr(key):
                m = re.search(rf'{key} "([^"]+)"', attrs)
                return m.group(1) if m else None

            rows.append({
                "chrom": f"chr{parts[0]}",  # add chr prefix if your BEDs use it
                "start": int(parts[3]),
                "end": int(parts[4]),
                "strand": parts[6],
                "gene_id": attr("gene_id"),
                "gene_name": attr("gene_name"),
                "biotype": attr("gene_biotype"),
            })
    return rows

genes = parse_gtf("annotation.gtf.gz")
table = pa.table({k: [g[k] for g in genes] for k in genes[0]})
# Write directly, or use DuckDB for validation first:
db = duckdb.connect()
db.register("genes", table)
db.execute("COPY genes TO 'gene_coordinates.parquet' (FORMAT PARQUET)")
```

**Gotchas:**
- Chromosome naming: Ensembl uses `1`, `2`, `X`; UCSC/BED files use `chr1`, `chr2`, `chrX`. Pick one convention and stick with it. Add `chr` prefix during conversion if needed.
- Feature types: GTF has `gene`, `transcript`, `exon`, `CDS`, etc. For gene-level overlaps, filter to `gene` only. For promoter analysis, you might want `transcript` (to get TSS positions).
- Gene ID versions: Ensembl IDs sometimes include versions (`ENSG00000141510.18`). Strip the version suffix if your expression data doesn't use it.

### BED → Parquet

BED files are simpler — tab-separated with fixed columns. DuckDB can read them directly:

```sql
-- DuckDB reads TSV natively, just name the columns
COPY (
  SELECT
    column0 AS chrom,
    column1::BIGINT AS start_bp,
    column2::BIGINT AS end_bp,
    column3 AS name,
    column4::DOUBLE AS score
  FROM read_csv('regions.bed', sep='\t', header=false)
) TO 'regions.parquet' (FORMAT PARQUET);
```

Or in Python if you need to process multiple BED files (e.g., one per tissue):

```python
import duckdb, glob
db = duckdb.connect()
beds = glob.glob("chromatin_states/*.bed")
db.execute("""
  COPY (
    SELECT
      regexp_extract(filename, '([A-Z]{2})_', 1) AS tissue_code,
      column0 AS chrom, column1::BIGINT AS start_bp, column2::BIGINT AS end_bp,
      column3 AS state_name
    FROM read_csv(?, sep='\t', header=false, filename=true)
  ) TO 'chromatin_bed.parquet' (FORMAT PARQUET)
""", [beds])
```

### Validating After Conversion

Always sanity-check your parquet against the source:

```python
db = duckdb.connect()
# Row count
db.execute("SELECT COUNT(*) FROM read_parquet('output.parquet')").fetchone()
# Chromosome distribution
db.execute("""
  SELECT chrom, COUNT(*) AS n, MIN(start_bp), MAX(end_bp)
  FROM read_parquet('output.parquet')
  GROUP BY chrom ORDER BY chrom
""").fetchall()
# Check for chr prefix consistency
db.execute("""
  SELECT chrom FROM read_parquet('output.parquet')
  WHERE chrom NOT LIKE 'chr%' LIMIT 5
""").fetchall()  # should be empty if you added prefixes
```

---

## 8. Adding New Data to the Demo

To add a new parquet table:

1. Place the `.parquet` file in `public/data/`
2. Add the table name to the `TABLES` array in `server.js`
3. If the table has `start`/`end` columns, add a view alias like the existing coordinate tables
4. Update the agent's schema in `src/lib/agent/prompts.ts` (SYSTEM_PROMPT)
5. Update the tool description in `src/lib/agent/tools.ts` (RUN_SQL_TOOL)

For derived views, add the `CREATE VIEW` SQL after the parquet loading block in `getDuckDB()`.
