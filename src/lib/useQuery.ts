/**
 * React hook for server-side DuckDB queries.
 *
 * Returns { data, loading, error } and re-queries when the SQL changes.
 *
 * Results are cached by SQL text for the life of the page. The tables are
 * Parquet files that do not change while the app is open, so the same SQL
 * always has the same answer. That makes a view instant when the user comes
 * back to it, and it collapses the duplicate request React's StrictMode
 * double-mount would otherwise send. While a new query is in flight `data`
 * keeps the previous answer: a plot holds its frame instead of emptying.
 */

import { useEffect, useRef, useState } from "react";
import { query as dbQuery } from "./db";
import type { QueryResult } from "./db";

export interface UseQueryResult<T> {
  data: T | null;
  loading: boolean;
  error: Error | null;
}

const MAX_ENTRIES = 200;
const settled = new Map<string, QueryResult>();
const inFlight = new Map<string, Promise<QueryResult>>();

function remember(sql: string, rows: QueryResult): void {
  settled.set(sql, rows);
  // A Map iterates in insertion order, so its first key is the oldest.
  if (settled.size > MAX_ENTRIES) {
    const oldest = settled.keys().next();
    if (!oldest.done) settled.delete(oldest.value);
  }
}

function fetchRows(sql: string): Promise<QueryResult> {
  const pending = inFlight.get(sql);
  if (pending) return pending;
  const request = dbQuery(sql)
    .then((rows) => {
      remember(sql, rows);
      return rows;
    })
    .finally(() => {
      inFlight.delete(sql);
    });
  inFlight.set(sql, request);
  return request;
}

/** Without a decoder the hook hands back the raw rows. */
export function useQuery(sql: string | null): UseQueryResult<QueryResult>;
/** With one, `decode` turns the raw rows into the shape the caller works in. */
export function useQuery<T>(sql: string | null, decode: (rows: QueryResult) => T): UseQueryResult<T>;
export function useQuery(
  sql: string | null,
  decode?: (rows: QueryResult) => unknown,
): UseQueryResult<unknown> {
  // The decoder is usually an inline function, new on every render. Reading
  // it through a ref keeps the SQL as the hook's only input.
  const decodeRef = useRef(decode);
  decodeRef.current = decode;
  const apply = (rows: QueryResult): unknown => (decodeRef.current ? decodeRef.current(rows) : rows);

  // The SQL whose answer is currently in `state.data`.
  const appliedRef = useRef<string | null>(null);
  const versionRef = useRef(0);

  const [state, setState] = useState<UseQueryResult<unknown>>(() => {
    const cached = sql ? settled.get(sql) : undefined;
    if (cached) {
      appliedRef.current = sql;
      return { data: apply(cached), loading: false, error: null };
    }
    return { data: null, loading: sql !== null, error: null };
  });

  useEffect(() => {
    const version = ++versionRef.current;
    if (!sql) {
      appliedRef.current = null;
      setState({ data: null, loading: false, error: null });
      return;
    }
    // The initial state already holds this answer: decoding it again would
    // hand the caller a new object and repaint everything for nothing.
    if (appliedRef.current === sql) return;

    const cached = settled.get(sql);
    if (cached) {
      appliedRef.current = sql;
      setState({ data: apply(cached), loading: false, error: null });
      return;
    }

    setState((previous) => ({ data: previous.data, loading: true, error: null }));
    fetchRows(sql)
      .then((rows) => {
        if (version !== versionRef.current) return;
        appliedRef.current = sql;
        setState({ data: apply(rows), loading: false, error: null });
      })
      .catch((cause: unknown) => {
        if (version !== versionRef.current) return;
        const error = cause instanceof Error ? cause : new Error(String(cause));
        setState((previous) => ({ data: previous.data, loading: false, error }));
      });
  }, [sql]);

  return state;
}
