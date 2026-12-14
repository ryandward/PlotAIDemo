/**
 * Light and dark theme. Ported from GenomeHub.
 *
 * The authoritative theme is the `data-theme` attribute on <html>, which
 * index.html stamps before first paint. Every consumer reads that attribute
 * and is notified through a MutationObserver, so a toggle from one call site
 * updates all of them, including the canvas plots (lib/plot/tokens.ts
 * subscribes the same way).
 */

import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const KEY = "plotai_theme";

function stored(): Theme | null {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" ? v : null;
}

function system(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function apply(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export function currentTheme(): Theme {
  const dom = document.documentElement.dataset.theme;
  if (dom === "dark" || dom === "light") return dom;
  return stored() ?? system();
}

/** Calls `onChange` whenever the theme attribute changes. Returns the unsubscribe. */
export function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // An OS-level flip is honored only while the user has made no explicit choice.
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const onSystem = () => {
    if (!stored()) apply(query.matches ? "dark" : "light");
  };
  query.addEventListener("change", onSystem);
  return () => {
    observer.disconnect();
    query.removeEventListener("change", onSystem);
  };
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, currentTheme);

  const toggle = () => {
    const next: Theme = currentTheme() === "dark" ? "light" : "dark";
    localStorage.setItem(KEY, next);
    apply(next);
  };

  return { theme, toggle } as const;
}
