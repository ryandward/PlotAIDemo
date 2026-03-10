/**
 * Static data profile — bundled at build time.
 *
 * Generated once by scripts/profile-parquet.py.
 * Imported synchronously so components can compute exact
 * canvas geometry at module level, before any render or effect.
 */

import profileJson from "./profile.json";
import { TISSUE_NAMES, HISTONE_MARKS } from "./study";

export interface ColumnProfile {
  type: string;
  distinct: number;
  values?: (string | null)[];
  min?: number;
  max?: number;
  max_length?: number;
  longest?: string;
}

export interface TableProfile {
  row_count: number;
  columns: Record<string, ColumnProfile>;
}

export const PROFILE: Record<string, TableProfile> = profileJson;

/** Get distinct values for a column. Nulls filtered out. */
export function columnValues(table: string, column: string): string[] {
  return (PROFILE[table]?.columns[column]?.values ?? []).filter(
    (v): v is string => v !== null,
  );
}

/** Get row count for a table. */
export function rowCount(table: string): number {
  return PROFILE[table]?.row_count ?? 0;
}

/** Get the longest value for a VARCHAR column. */
export function longestValue(table: string, column: string): string {
  return PROFILE[table]?.columns[column]?.longest ?? "";
}

/** Get min/max for a numeric column. */
export function columnRange(table: string, column: string): [number, number] {
  const col = PROFILE[table]?.columns[column];
  return [col?.min ?? 0, col?.max ?? 0];
}

/** Compute log2(x+1) range across multiple columns of a table. */
/**
 * Longest row label across all plots — gene IDs, tissue names, mark names.
 * Used by StableCounter reserve to align label columns site-wide.
 */
const _longestGene = longestValue("expression_wide", "gene_id");
const _longestTissue = Object.values(TISSUE_NAMES).reduce((a, b) => a.length >= b.length ? a : b, "");
const _longestMark = HISTONE_MARKS.reduce((a: string, b) => a.length >= b.id.length ? a : b.id, "");
export const LONGEST_ROW_LABEL = [_longestGene, _longestTissue, _longestMark].reduce((a, b) => a.length >= b.length ? a : b, "");

export function logRange(table: string, columns: string[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const col of columns) {
    const [cMin, cMax] = columnRange(table, col);
    lo = Math.min(lo, Math.log2(cMin + 1));
    hi = Math.max(hi, Math.log2(cMax + 1));
  }
  return [Number.isFinite(lo) ? lo : 0, Number.isFinite(hi) ? hi : 0];
}
