/**
 * WebR singleton — boots R WASM + installs ggplot2 once,
 * then renders ggplot code with a data frame into a PNG blob URL.
 */

// Load webR entirely from CDN — Vite can't bundle the WASM/worker assets.
// The npm "webr" package is kept only for types.
import type { WebR as WebRType } from "webr";

const WEBR_CDN = "https://webr.r-wasm.org/v0.5.8/webr.mjs";

let instance: WebRType | null = null;
let initPromise: Promise<WebRType> | null = null;

/** Status callback for loading UI */
export type WebRStatus = (msg: string) => void;

async function boot(onStatus?: WebRStatus): Promise<WebRType> {
  try {
    onStatus?.("Loading R runtime...");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { WebR } = await import(/* @vite-ignore */ WEBR_CDN) as any;
    const webR: WebRType = new WebR();
    await webR.init();

    onStatus?.("Installing tidyverse (first time only)...");
    await webR.installPackages(["tidyverse", "reshape2", "patchwork", "pheatmap", "ggrepel", "viridis"]);

    onStatus?.("Loading packages...");
    await webR.evalRVoid("library(tidyverse); library(reshape2); library(patchwork); library(pheatmap); library(ggrepel); library(viridis)");

    return webR;
  } catch (err) {
    // Reset so next attempt retries from scratch
    instance = null;
    initPromise = null;
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`WebR failed to load: ${msg}`);
  }
}

export async function getWebR(onStatus?: WebRStatus): Promise<WebRType> {
  if (instance) return instance;
  if (!initPromise) {
    initPromise = boot(onStatus).then((r) => {
      instance = r;
      return r;
    });
  }
  return initPromise;
}

/**
 * Run ggplot2 code with a data frame and return a blob URL for the rendered PNG.
 *
 * @param df - Array of row objects (from SQL result)
 * @param code - R code that uses `df` and produces a ggplot
 * @param onStatus - Optional status callback
 * @returns blob URL of the rendered PNG image
 */
export async function renderGgplot(
  df: Record<string, unknown>[],
  code: string,
  onStatus?: WebRStatus,
  width = 600,
  height = 450,
): Promise<string> {
  const webR = await getWebR(onStatus);
  onStatus?.("Rendering plot...");

  const shelter = await new webR.Shelter();
  try {
    // Wrap code so the last expression is always print()'ed —
    // ggplot objects must be explicitly printed in non-interactive contexts.
    const wrappedCode = `
      .result <- (function() {
        ${code}
      })()
      if (inherits(.result, "gg") || inherits(.result, "patchwork")) print(.result)
    `;

    const capture = await shelter.captureR(wrappedCode, {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      env: { df } as any,
      captureGraphics: {
        width,
        height,
        bg: "white",
      },
    });

    if (capture.images.length === 0) {
      // Surface R errors, warnings, and messages
      const output = capture.output
        .map((o: { type: string; data: unknown }) => `[${o.type}] ${String(o.data ?? "")}`)
        .join("\n")
        .trim();
      throw new Error(output || "R produced no plot — check the code for errors.");
    }

    // Convert ImageBitmap to blob URL
    const img = capture.images[0];
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d")!.drawImage(img, 0, 0);

    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), "image/png"),
    );
    return URL.createObjectURL(blob);
  } finally {
    shelter.purge();
  }
}
