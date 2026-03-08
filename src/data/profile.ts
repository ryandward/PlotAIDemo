/**
 * Static data profile — bundled at build time.
 *
 * Generated once by scripts/profile-parquet.py.
 * Imported synchronously so components can compute exact
 * canvas geometry at module level, before any render or effect.
 */

import profileJson from "./profile.json";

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
