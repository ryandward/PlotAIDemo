/**
 * React hook for server-side DuckDB queries.
 *
 * Returns { data, loading, error } with automatic re-query on SQL change.
 */

import { useState, useEffect, useRef } from 'react';
import { query as dbQuery } from './db';
import type { QueryResult } from './db';

interface UseQueryResult<T = QueryResult> {
  data: T | null;
  loading: boolean;
  error: Error | null;
}

export function useQuery<T = QueryResult>(
  sql: string | null,
  transform?: (rows: QueryResult) => T,
): UseQueryResult<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const versionRef = useRef(0);
  const transformRef = useRef(transform);
  transformRef.current = transform;

  useEffect(() => {
    if (!sql) {
      setData(null);
      setLoading(false);
      return;
    }

    const version = ++versionRef.current;
    setLoading(true);
    setError(null);

    dbQuery(sql)
      .then((rows) => {
        if (version !== versionRef.current) return;
        const fn = transformRef.current;
        const result = fn ? fn(rows) : (rows as unknown as T);
        setData(result);
        setLoading(false);
      })
      .catch((err) => {
        if (version !== versionRef.current) return;
        setError(err);
        setLoading(false);
      });
  }, [sql]);

  return { data, loading, error };
}
