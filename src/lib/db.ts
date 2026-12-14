/**
 * DuckDB query client — sends SQL to the server-side DuckDB instance.
 *
 * The server runs a native DuckDB process with all parquet files
 * pre-registered as views. This module is a thin fetch wrapper.
 *
 * A query can fail in two different ways, and the reader needs to know
 * which. The server can reject the SQL, and then it says why in a JSON
 * `error`. Or nothing sensible answers at all: the server is not running, so
 * the dev proxy or a gateway replies with a bare status and no JSON. The
 * second case used to surface as "Internal Server Error", which names
 * neither the cause nor the fix.
 */

export type QueryResult = Record<string, unknown>[];

/** What to tell the reader when no query server answered. */
const UNREACHABLE = import.meta.env.DEV
  ? 'The query server is not answering. "npm run dev" starts the frontend only, so run "npm start" beside it and reload.'
  : "The query server is not answering. Reload in a moment.";

/** The server's own explanation, when the response carried one. */
function serverMessage(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  return typeof body.error === "string" && body.error !== "" ? body.error : null;
}

export async function query(sql: string): Promise<QueryResult> {
  let res: Response;
  try {
    res = await fetch("/api/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sql }),
    });
  } catch {
    // fetch only rejects when the request never got an HTTP answer.
    throw new Error(UNREACHABLE);
  }

  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw new Error(serverMessage(body) ?? UNREACHABLE);
  }

  return res.json();
}
