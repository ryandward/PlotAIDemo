#!/usr/bin/env python3
"""Convert CanFam3.1 GTF to gene_coordinates.parquet for DuckDB overlap queries."""

import gzip
import re
import duckdb

GTF = "data/canfam3.1.gtf.gz"
OUT = "public/data/gene_coordinates.parquet"

genes = []

with gzip.open(GTF, "rt") as f:
    for line in f:
        if line.startswith("#"):
            continue
        parts = line.strip().split("\t")
        if len(parts) < 9 or parts[2] != "gene":
            continue

        chrom = f"chr{parts[0]}"  # BED files use chr prefix
        start = int(parts[3])
        end = int(parts[4])
        strand = parts[6]
        attrs = parts[8]

        gene_id_m = re.search(r'gene_id "([^"]+)"', attrs)
        gene_name_m = re.search(r'gene_name "([^"]+)"', attrs)
        biotype_m = re.search(r'gene_biotype "([^"]+)"', attrs)

        if not gene_id_m:
            continue

        genes.append({
            "gene_id": gene_id_m.group(1),
            "chrom": chrom,
            "gene_start": start,
            "gene_end": end,
            "strand": strand,
            "gene_name": gene_name_m.group(1) if gene_name_m else None,
            "biotype": biotype_m.group(1) if biotype_m else None,
        })

print(f"Parsed {len(genes)} genes from GTF")

# Write to parquet via DuckDB
db = duckdb.connect()
import pyarrow as pa
table = pa.table({
    "gene_id": [g["gene_id"] for g in genes],
    "chrom": [g["chrom"] for g in genes],
    "gene_start": [g["gene_start"] for g in genes],
    "gene_end": [g["gene_end"] for g in genes],
    "strand": [g["strand"] for g in genes],
    "gene_name": [g["gene_name"] for g in genes],
    "biotype": [g["biotype"] for g in genes],
})
db.register("genes_arrow", table)
db.execute("CREATE TABLE genes AS SELECT * FROM genes_arrow")

# Check how many match expression data
expr_path = "public/data/expression_wide.parquet"
matched = db.execute(f"""
    SELECT COUNT(*) FROM genes g
    JOIN read_parquet('{expr_path}') e ON g.gene_id = e.gene_id
""").fetchone()[0]

total_expr = db.execute(f"SELECT COUNT(*) FROM read_parquet('{expr_path}')").fetchone()[0]
print(f"Matched {matched}/{total_expr} expression genes ({100*matched/total_expr:.1f}%)")

# Check gene_name coverage
named = db.execute("SELECT COUNT(*) FROM genes WHERE gene_name IS NOT NULL").fetchone()[0]
print(f"Genes with names: {named}/{len(genes)} ({100*named/len(genes):.1f}%)")

# How many expression genes now get a name via GTF?
new_names = db.execute(f"""
    SELECT COUNT(*) FROM genes g
    JOIN read_parquet('{expr_path}') e ON g.gene_id = e.gene_id
    WHERE g.gene_name IS NOT NULL
""").fetchone()[0]
print(f"Expression genes with GTF names: {new_names}/{total_expr} ({100*new_names/total_expr:.1f}%)")

db.execute(f"COPY genes TO '{OUT}' (FORMAT PARQUET)")
print(f"Wrote {OUT}")
