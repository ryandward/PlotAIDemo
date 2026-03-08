#!/usr/bin/env python3
"""
Convert Son et al. 2023 extracted data to Parquet files for DuckDB WASM.

Input:  data/epic-dog/ (JSON, TSV, BED)
Output: public/data/   (Parquet, zstd compressed)
"""

import duckdb
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "data", "epic-dog")
DST = os.path.join(ROOT, "public", "data")
os.makedirs(DST, exist_ok=True)

con = duckdb.connect()


def convert_json(name, sql_override=None):
    """Convert a JSON file to Parquet."""
    src_path = os.path.join(SRC, f"{name}.json")
    dst_path = os.path.join(DST, f"{name}.parquet")
    if sql_override:
        sql = sql_override
    else:
        sql = f"SELECT * FROM read_json_auto('{src_path}')"
    con.execute(
        f"COPY ({sql}) TO '{dst_path}' (FORMAT PARQUET, COMPRESSION 'ZSTD')"
    )
    src_size = os.path.getsize(src_path)
    dst_size = os.path.getsize(dst_path)
    print(f"  {name}: {src_size/1024:.0f}K JSON → {dst_size/1024:.0f}K Parquet ({dst_size/src_size*100:.0f}%)")


# ── 1. Expression matrix (wide → long format for flexibility) ──
print("Converting expression matrix...")
src = os.path.join(SRC, "expression_matrix.json")
with open(src) as f:
    data = json.load(f)

tissues = data["tissues"]
tissue_names = data["tissue_names"]

# Write genes to a temp table, then pivot to long format
con.execute("CREATE TABLE tmp_expr AS SELECT * FROM read_json_auto(?)", [src])

# Unnest genes array into rows, then extract struct fields
cols = ", ".join([f'g."{t}"' for t in tissues])
con.execute(
    f"""COPY (
        SELECT g.gene_id, {cols}
        FROM (SELECT UNNEST(genes) AS g FROM tmp_expr)
    ) TO '{os.path.join(DST, "expression_wide.parquet")}'
    (FORMAT PARQUET, COMPRESSION 'ZSTD')
    """
)

# Long format (gene, tissue, fpkm — good for filtering/aggregation)
values_list = ", ".join([f"('{t}', g.\"{t}\")" for t in tissues])
con.execute(
    f"""COPY (
        SELECT g.gene_id, u.tissue_code, u.fpkm
        FROM (SELECT UNNEST(genes) AS g FROM tmp_expr),
        LATERAL (VALUES {values_list}) AS u(tissue_code, fpkm)
    ) TO '{os.path.join(DST, "expression_long.parquet")}'
    (FORMAT PARQUET, COMPRESSION 'ZSTD')
    """
)

wide_size = os.path.getsize(os.path.join(DST, "expression_wide.parquet"))
long_size = os.path.getsize(os.path.join(DST, "expression_long.parquet"))
src_size = os.path.getsize(src)
print(f"  expression_wide: {src_size/1024:.0f}K JSON → {wide_size/1024:.0f}K Parquet")
print(f"  expression_long: {src_size/1024:.0f}K JSON → {long_size/1024:.0f}K Parquet")
con.execute("DROP TABLE tmp_expr")


# ── 2. Tissue metadata (tissue codes → full names) ──
print("Converting tissue metadata...")
rows = [(code, tissue_names[code]) for code in tissues]
con.execute("CREATE TABLE tmp_tissues AS SELECT * FROM VALUES " +
            ", ".join([f"('{c}', '{n}')" for c, n in rows]) +
            " AS t(tissue_code, tissue_name)")
con.execute(
    f"COPY (SELECT * FROM tmp_tissues) TO '{os.path.join(DST, 'tissues.parquet')}' "
    f"(FORMAT PARQUET, COMPRESSION 'ZSTD')"
)
print(f"  tissues: {len(rows)} records")
con.execute("DROP TABLE tmp_tissues")


# ── 3. Smaller JSON tables ──
print("Converting JSON tables...")
for name in [
    "tissue_specific_genes",
    "species_specific_genes",
    "chip_seq_qc",
    "rna_seq_qc",
    "mbd_seq_qc",
    "human_gwas",
    "dog_gwas",
    "tsdmr_stats",
    "barkbase",
]:
    convert_json(name)

# Gene categories (dict → table)
print("Converting gene categories...")
src_path = os.path.join(SRC, "gene_categories.json")
with open(src_path) as f:
    cats = json.load(f)
vals = ", ".join([f"('{k}', {v})" for k, v in cats.items()])
con.execute(
    f"COPY (SELECT * FROM VALUES {vals} AS t(category, gene_count)) "
    f"TO '{os.path.join(DST, 'gene_categories.parquet')}' "
    f"(FORMAT PARQUET, COMPRESSION 'ZSTD')"
)
print(f"  gene_categories: {len(cats)} categories")


# ── 4. Chromatin state BED files → aggregated distributions ──
print("Aggregating chromatin states from BED files...")
bed_dir = os.path.join(SRC, "bed", "04_chrom_states_canFam3.1")
if os.path.isdir(bed_dir):
    all_rows = []
    for bed_file in sorted(os.listdir(bed_dir)):
        if not bed_file.endswith("_13_dense.bed"):
            continue
        tissue_code = bed_file.split("_")[0]
        bed_path = os.path.join(bed_dir, bed_file)

        # BED dense format: chrom, start, end, name, score, strand, thickStart, thickEnd, itemRgb
        # name = state ID (E1-E13), score = 0, itemRgb = color
        result = con.execute(f"""
            SELECT
                column3 AS state_name,
                COUNT(*) AS segment_count,
                SUM(column2 - column1) AS total_bp
            FROM read_csv_auto('{bed_path}', delim='\t', header=false)
            GROUP BY column3
            ORDER BY column3
        """).fetchall()

        for state_name, seg_count, total_bp in result:
            all_rows.append((tissue_code, state_name, seg_count, total_bp))

    # Write aggregated chromatin states
    con.execute(
        "CREATE TABLE tmp_chrom AS SELECT * FROM VALUES " +
        ", ".join([f"('{tc}', '{sn}', {sc}, {tb})" for tc, sn, sc, tb in all_rows]) +
        " AS t(tissue_code, state_name, segment_count, total_bp)"
    )
    con.execute(
        f"COPY (SELECT * FROM tmp_chrom) TO '{os.path.join(DST, 'chromatin_states.parquet')}' "
        f"(FORMAT PARQUET, COMPRESSION 'ZSTD')"
    )
    print(f"  chromatin_states: {len(all_rows)} rows (11 tissues × 13 states)")
    con.execute("DROP TABLE tmp_chrom")

    # Also convert raw BED to a single combined parquet for the Raw Data section
    print("Converting all chromatin BED to single Parquet...")
    bed_files = sorted(
        [os.path.join(bed_dir, f) for f in os.listdir(bed_dir) if f.endswith(".bed")]
    )
    union_parts = []
    for bed_path in bed_files:
        tc = os.path.basename(bed_path).split("_")[0]
        union_parts.append(
            f"SELECT '{tc}' AS tissue_code, column0 AS chrom, column1 AS start, "
            f"column2 AS \"end\", column3 AS state_name, column8 AS item_rgb "
            f"FROM read_csv_auto('{bed_path}', delim='\t', header=false)"
        )
    union_sql = " UNION ALL ".join(union_parts)
    con.execute(
        f"COPY ({union_sql}) TO '{os.path.join(DST, 'chromatin_bed.parquet')}' "
        f"(FORMAT PARQUET, COMPRESSION 'ZSTD', ROW_GROUP_SIZE 122880)"
    )
    bed_parquet_size = os.path.getsize(os.path.join(DST, "chromatin_bed.parquet"))
    print(f"  chromatin_bed: 359M BED → {bed_parquet_size/1024/1024:.1f}M Parquet")


# ── 5. Super-enhancer BED files ──
print("Converting super-enhancer BED files...")
se_dir = os.path.join(SRC, "bed", "05_Super-enhancer")
if os.path.isdir(se_dir):
    se_files = sorted([f for f in os.listdir(se_dir) if f.endswith(".bed")])
    if se_files:
        union_parts = []
        for se_file in se_files:
            # Filename pattern: H3K27ac_XX_SE.bed
            parts = se_file.replace(".bed", "").split("_")
            tissue_code = parts[1] if len(parts) >= 3 else parts[0]
            se_path = os.path.join(se_dir, se_file)
            union_parts.append(
                f"SELECT '{tissue_code}' AS tissue_code, column0 AS chrom, "
                f"column1 AS start, column2 AS \"end\" "
                f"FROM read_csv_auto('{se_path}', delim='\t', header=false)"
            )
        union_sql = " UNION ALL ".join(union_parts)
        con.execute(
            f"COPY ({union_sql}) TO '{os.path.join(DST, 'super_enhancers.parquet')}' "
            f"(FORMAT PARQUET, COMPRESSION 'ZSTD')"
        )
        se_size = os.path.getsize(os.path.join(DST, "super_enhancers.parquet"))
        print(f"  super_enhancers: {len(se_files)} files → {se_size/1024:.0f}K Parquet")


# ── 6. Methylome data ──
print("Converting methylome data...")
meth_dir = os.path.join(SRC, "bed", "06_Methylome")
if os.path.isdir(meth_dir):
    meth_files = sorted([f for f in os.listdir(meth_dir) if f.endswith(".bed.gz") or f.endswith(".bed")])
    if meth_files:
        union_parts = []
        for mf in meth_files:
            mf_path = os.path.join(meth_dir, mf)
            # Extract tissue and type from filename
            name = mf.replace(".bed.gz", "").replace(".bed", "")
            union_parts.append(
                f"SELECT '{name}' AS source, column0 AS chrom, "
                f"column1 AS start, column2 AS \"end\" "
                f"FROM read_csv_auto('{mf_path}', delim='\t', header=false)"
            )
        union_sql = " UNION ALL ".join(union_parts)
        try:
            con.execute(
                f"COPY ({union_sql}) TO '{os.path.join(DST, 'methylome.parquet')}' "
                f"(FORMAT PARQUET, COMPRESSION 'ZSTD')"
            )
            meth_size = os.path.getsize(os.path.join(DST, "methylome.parquet"))
            print(f"  methylome: {len(meth_files)} files → {meth_size/1024:.0f}K Parquet")
        except Exception as e:
            print(f"  methylome: skipped ({e})")


# ── 7. Data profile — run once, save as static JSON ──
print("\nProfiling all Parquet files...")
DISTINCT_THRESHOLD = 50  # inline distinct values for low-cardinality columns

profile = {}
for f in sorted(os.listdir(DST)):
    if not f.endswith(".parquet"):
        continue
    table = f.replace(".parquet", "")
    path = os.path.join(DST, f)

    # Schema + row count
    schema = con.execute(f"DESCRIBE SELECT * FROM '{path}'").fetchall()
    row_count = con.execute(f"SELECT COUNT(*) FROM '{path}'").fetchone()[0]

    columns = {}
    for col_name, col_type, *_ in schema:
        col_info = {"type": col_type}

        # Distinct count
        n_distinct = con.execute(
            f'SELECT COUNT(DISTINCT "{col_name}") FROM \'{path}\''
        ).fetchone()[0]
        col_info["distinct"] = n_distinct

        # For low-cardinality columns, store actual distinct values
        if n_distinct <= DISTINCT_THRESHOLD:
            vals = con.execute(
                f'SELECT DISTINCT "{col_name}"::VARCHAR AS v FROM \'{path}\' ORDER BY v'
            ).fetchall()
            col_info["values"] = [row[0] for row in vals]

        # Min/max for numeric types
        if col_type in ("INTEGER", "BIGINT", "DOUBLE", "FLOAT", "HUGEINT"):
            minmax = con.execute(
                f'SELECT MIN("{col_name}"), MAX("{col_name}") FROM \'{path}\''
            ).fetchone()
            col_info["min"] = float(minmax[0]) if minmax[0] is not None else None
            col_info["max"] = float(minmax[1]) if minmax[1] is not None else None

        columns[col_name] = col_info

    profile[table] = {"row_count": row_count, "columns": columns}
    print(f"  {table}: {row_count} rows, {len(columns)} columns")

profile_path = os.path.join(DST, "profile.json")
with open(profile_path, "w") as f:
    json.dump(profile, f, indent=2)
print(f"\nProfile saved to {profile_path}")


# ── Summary ──
print("\n=== Parquet files ===")
total = 0
for f in sorted(os.listdir(DST)):
    if f.endswith(".parquet"):
        size = os.path.getsize(os.path.join(DST, f))
        total += size
        print(f"  {f}: {size/1024:.0f}K")
print(f"  TOTAL: {total/1024/1024:.1f}M")

con.close()
print("\nDone!")
