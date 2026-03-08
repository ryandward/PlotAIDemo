#!/usr/bin/env python3
"""
Profile all Parquet files and save as static JSON.

Run once after parquet conversion. The app imports profile.json
to drive visualization shape — no runtime schema discovery needed.
"""

import duckdb
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PARQUET_DIR = os.path.join(ROOT, "public", "data")
OUT_DIR = os.path.join(ROOT, "src", "data")
DISTINCT_THRESHOLD = 50

con = duckdb.connect()
profile = {}

for f in sorted(os.listdir(PARQUET_DIR)):
    if not f.endswith(".parquet"):
        continue
    table = f.replace(".parquet", "")
    path = os.path.join(PARQUET_DIR, f)

    schema = con.execute(f"DESCRIBE SELECT * FROM '{path}'").fetchall()
    row_count = con.execute(f"SELECT COUNT(*) FROM '{path}'").fetchone()[0]

    columns = {}
    for col_name, col_type, *_ in schema:
        col_info = {"type": col_type}

        n_distinct = con.execute(
            f"""SELECT COUNT(DISTINCT "{col_name}") FROM '{path}'"""
        ).fetchone()[0]
        col_info["distinct"] = n_distinct

        if n_distinct <= DISTINCT_THRESHOLD:
            vals = con.execute(
                f"""SELECT DISTINCT "{col_name}"::VARCHAR AS v FROM '{path}' ORDER BY v"""
            ).fetchall()
            col_info["values"] = [row[0] for row in vals]

        if col_type in ("INTEGER", "BIGINT", "DOUBLE", "FLOAT", "HUGEINT"):
            minmax = con.execute(
                f"""SELECT MIN("{col_name}"), MAX("{col_name}") FROM '{path}'"""
            ).fetchone()
            col_info["min"] = float(minmax[0]) if minmax[0] is not None else None
            col_info["max"] = float(minmax[1]) if minmax[1] is not None else None

        if col_type == "VARCHAR":
            max_len = con.execute(
                f"""SELECT MAX(LENGTH("{col_name}")) FROM '{path}'"""
            ).fetchone()[0]
            col_info["max_length"] = int(max_len) if max_len is not None else 0
            longest = con.execute(
                f"""SELECT "{col_name}" FROM '{path}'
                    WHERE LENGTH("{col_name}") = {max_len} LIMIT 1"""
            ).fetchone()
            if longest:
                col_info["longest"] = longest[0]

        columns[col_name] = col_info

    profile[table] = {"row_count": row_count, "columns": columns}
    print(f"  {table}: {row_count} rows, {len(columns)} columns")

profile_path = os.path.join(OUT_DIR, "profile.json")
with open(profile_path, "w") as f:
    json.dump(profile, f, indent=2)

print(f"\nProfile saved to {profile_path}")
con.close()
