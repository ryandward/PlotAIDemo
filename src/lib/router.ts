/**
 * Hash routing for the app's views.
 *
 * A route is `#/<view>?<params>`, for example `#/locus?gene=GFAP`. The hash
 * is the single source of truth: the nav links are plain anchors, the back
 * button works, and a view can be linked to with its state.
 */

import { useMemo, useSyncExternalStore } from "react";

export const VIEW_IDS = [
  "expression",
  "histones",
  "chromatin",
  "locus",
  "variants",
  "conservation",
  "tables",
] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export interface Route {
  view: ViewId;
  params: URLSearchParams;
}

/** The section anchors the page used before it had views. Old links still land. */
const LEGACY: Record<string, ViewId> = {
  atlas: "expression",
  data: "tables",
};

function isViewId(value: string): value is ViewId {
  return (VIEW_IDS as readonly string[]).includes(value);
}

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/, "");
  const [path, query = ""] = raw.split("?");
  const name = LEGACY[path] ?? path;
  return {
    view: isViewId(name) ? name : "expression",
    params: new URLSearchParams(query),
  };
}

export function hrefFor(view: ViewId, params?: Record<string, string>): string {
  const query = params ? new URLSearchParams(params).toString() : "";
  return query ? `#/${view}?${query}` : `#/${view}`;
}

export function navigate(view: ViewId, params?: Record<string, string>): void {
  window.location.hash = hrefFor(view, params);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

function snapshot(): string {
  return window.location.hash;
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, snapshot, snapshot);
  return useMemo(() => parseRoute(hash), [hash]);
}
