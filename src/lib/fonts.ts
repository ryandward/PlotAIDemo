/**
 * Fonts that are present in some checkouts and absent in others.
 *
 * Marund is GenomeHub's sans. Its file is not committed to this repo, so a
 * clone or a deploy does not have it. A CSS `@font-face` cannot be
 * conditional: it would make every such build request a file that is not
 * there. The glob below is resolved at build time instead. With the file in
 * `src/assets/fonts/` the bundler emits it and this registers the face;
 * without it the glob is empty, nothing is requested, and the font stack in
 * tokens.css falls through to its metric-matched fallback.
 */

const marund = import.meta.glob<string>("../assets/fonts/Marund*.woff2", {
  eager: true,
  query: "?url",
  import: "default",
});

export function registerOptionalFonts(): void {
  for (const url of Object.values(marund)) {
    const face = new FontFace("Marund", `url(${url}) format("woff2")`, {
      weight: "500",
      style: "normal",
      display: "swap",
    });
    // Added before it loads, so the document's font set reports the load and
    // the canvas plots lay their labels out again when the face arrives.
    document.fonts.add(face);
    void face.load();
  }
}
