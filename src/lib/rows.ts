/**
 * Decoding query results.
 *
 * `/api/query` returns rows as `Record<string, unknown>`: the server sends
 * whatever DuckDB produced, and a BIGINT may arrive as a number or as a
 * string. A view decodes each row into its own typed shape at the boundary
 * with these, so nothing downstream has to wonder what a field holds.
 */

/** A numeric field. Anything that is not a finite number decodes to 0. */
export function asNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

/** A text field. NULL decodes to the empty string. */
export function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}
