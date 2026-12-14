/**
 * State that outlives the view that owns it.
 *
 * Only the active view is mounted, so plain `useState` would reset a view's
 * sliders and selections every time the user left it and came back. This is
 * `useState` backed by a module-level map: the value survives the unmount and
 * is restored on the next mount, for the life of the page.
 */

import { useCallback, useState } from "react";

const store = new Map<string, unknown>();

export function useViewState<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => (store.has(key) ? (store.get(key) as T) : initial));

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
        store.set(key, resolved);
        return resolved;
      });
    },
    [key],
  );

  return [value, set];
}
