// ── FIFO limits ──────────────────────────────────────────────────────

export const MAX_NOTES = 12; // agent findings — oldest evicted first
export const MAX_QUERY_LOG = 20; // auto-summaries of SQL results

/** Cap notes, evicting oldest. */
export function trimNotes(notes: string[]): string[] {
  return notes.length > MAX_NOTES ? notes.slice(-MAX_NOTES) : notes;
}

/** Cap query log, evicting oldest. */
export function trimQueryLog(log: string[]): string[] {
  return log.length > MAX_QUERY_LOG ? log.slice(-MAX_QUERY_LOG) : log;
}

/** Compact summary of a SQL result for the query log. */
export function summarizeQueryResult(
  reasoning: string,
  rows: Record<string, unknown>[],
): string {
  const n = rows.length;
  const cols = n > 0 ? Object.keys(rows[0]) : [];

  const formatVal = (v: unknown): string => {
    if (v == null) return "null";
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : (v as number).toFixed(2);
    const s = String(v);
    return s.length > 25 ? s.slice(0, 25) + "…" : s;
  };

  const formatRow = (r: Record<string, unknown>): string =>
    cols.slice(0, 5).map((c) => `${c}=${formatVal(r[c])}`).join(", ") +
    (cols.length > 5 ? ` (+${cols.length - 5} cols)` : "");

  let preview: string;
  if (n === 0) {
    preview = "(empty)";
  } else if (n <= 5) {
    preview = rows.map(formatRow).join(" | ");
  } else {
    preview = rows.slice(0, 2).map(formatRow).join(" | ") + ` … (+${n - 2} rows)`;
  }

  return `${reasoning} → ${n} rows [${cols.join(", ")}]: ${preview}`;
}

/** Parse an API error response into a user-friendly message. */
export function friendlyApiError(status: number, body: string): string {
  // Try to extract the message from Anthropic's JSON error format
  try {
    const parsed = JSON.parse(body);
    const msg: string = parsed?.error?.message ?? "";
    const type: string = parsed?.error?.type ?? "";

    if (msg.includes("credit balance") || msg.includes("billing"))
      return "The advisor is temporarily unavailable (API billing issue). Please check your Anthropic account.";
    if (type === "authentication_error")
      return "The advisor can't connect — API key is invalid or missing.";
    if (type === "rate_limit_error" || status === 429)
      return "The advisor is being rate-limited. Please wait a moment and try again.";
    if (type === "overloaded_error" || status === 529)
      return "The advisor is temporarily overloaded. Please try again in a few seconds.";
    if (msg) return `Advisor error: ${msg}`;
  } catch {
    // Not JSON — fall through
  }

  if (status === 401) return "The advisor can't connect — API key is invalid or missing.";
  if (status === 429) return "The advisor is being rate-limited. Please wait a moment and try again.";
  if (status >= 500) return "The advisor service is temporarily down. Please try again shortly.";
  return `Advisor error (${status}): ${body.slice(0, 200)}`;
}
