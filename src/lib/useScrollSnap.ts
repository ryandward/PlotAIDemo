import { useEffect, useRef, type RefObject } from "react";

/**
 * Scroll an element into view when a watched value changes.
 * Skips the initial mount.
 */
export function useScrollSnap<T>(ref: RefObject<HTMLElement | null>, value: T): void {
  const initial = useRef(true);
  useEffect(() => {
    if (initial.current) { initial.current = false; return; }
    ref.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [value, ref]);
}
