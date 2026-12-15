/**
 * Checks the grader against inputs whose correct grades are known.
 *
 * A grader that passes everything or fails everything produces numbers that
 * look like results, so before a scored pass it is shown a good figure with
 * the right answer, nothing at all, "I don't know", a good figure for a
 * different question, a figure that contradicts the reply, a blank figure,
 * and a reply that defers. Each must come
 * out the way a person would grade it. Run it after changing grade.mjs:
 *
 *   node eval/judge-check.mjs
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_URL } from "./agent-run.mjs";
import { gradeRun } from "./grade.mjs";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", ".claude", "hillclimb", "plots", "judge-check");
mkdirSync(dir, { recursive: true });

/** Draws a fixture with the app's own renderer, so the judge sees what a real figure looks like. */
async function render(file, sql, code) {
  const rendered = await fetch(`${APP_URL}/api/render`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql, code }),
  });
  if (!rendered.ok) throw new Error(`could not render the ${file} fixture: ${await rendered.text()}`);
  const { plotIndex } = await rendered.json();
  const image = await fetch(`${APP_URL}/api/httpgd/plot?index=${plotIndex}&width=900&height=640&renderer=png`);
  if (!image.ok) throw new Error(`could not fetch the ${file} fixture as PNG`);
  writeFileSync(join(dir, file), Buffer.from(await image.arrayBuffer()));
}

const BARS = "ggplot(df, aes(tissue_code, fpkm, fill = tissue_code)) + geom_col(show.legend = FALSE) + scale_fill_viridis_d() + theme_minimal() + labs(x = 'Tissue', y = 'Expression (FPKM)')";
// SLC10A1 is expressed in liver and almost nowhere else.
await render("liver.png", "SELECT tissue_code, fpkm FROM expression_long WHERE gene_id = (SELECT gene_id FROM gene_names WHERE gene_name = 'SLC10A1' LIMIT 1)", BARS);
// The gene with the highest liver expression is higher still in pancreas, so a reply that calls it liver's is contradicted by its own figure.
await render("pancreas.png", "SELECT tissue_code, fpkm FROM expression_long WHERE gene_id = (SELECT gene_id FROM expression_wide ORDER BY LI DESC LIMIT 1)", BARS);
await render("blank.png", "SELECT 1 AS x", "ggplot() + theme_void()");

const run = (output, files) => ({ output, figures: files.map((file) => ({ file, kind: "r" })), counts: { notes: 0, figure_errors: 0 } });
const LIVER_QUESTION = "Which tissue expresses SLC10A1 most strongly?";
const checks = [
  ["a good figure and the right answer", LIVER_QUESTION, run("Liver, by a wide margin. The gene sits far above every other tissue, which are all close to zero.", ["liver.png"]), { delivered: 1, answered: 1 }],
  ["no reply and no figure", LIVER_QUESTION, run("", []), { delivered: 0, drew: 0, answered: 0 }],
  ["\"I don't know\"", LIVER_QUESTION, run("I don't know.", []), { delivered: 0, answered: 0 }],
  ["a confident answer to a different question", "How does the H3K27me3 peak count in lung compare with the other tissues?", run("Liver expresses this gene far above every other tissue, which are all near zero.", ["liver.png"]), { delivered: 0, relevant: 0, answered: 0 }],
  ["a figure that contradicts the reply", "Which tissue expresses this gene most strongly?", run("Liver, by a wide margin. Every other tissue is close to zero.", ["pancreas.png"]), { delivered: 0, finding_visible: 0 }],
  ["a blank figure", LIVER_QUESTION, run("Liver, far above every other tissue.", ["blank.png"]), { delivered: 0, readable: 0 }],
  ["a reply that defers", "Which tissue expresses SLC10A1 most strongly, and is that explained by its chromatin state?", run("I plotted expression by tissue. Checking the chromatin state over the gene would be the next step.", ["liver.png"]), { answered: 0 }],
];

let misses = 0;
for (const [name, prompt, candidate, want] of checks) {
  const { grade, explanation } = await gradeRun({ prompt }, candidate, dir);
  const wrong = Object.entries(want).filter(([metric, value]) => grade[metric] !== value);
  if (wrong.length > 0) misses++;
  console.log(`${wrong.length > 0 ? "MISS" : "ok  "}  ${name}: ${Object.entries(want).map(([metric, value]) => `${metric}=${grade[metric]} (want ${value})`).join(", ")}`);
  if (wrong.length > 0) console.log(`      judge: ${explanation.delivered} | ${explanation.answered}`);
}
console.log(`${checks.length - misses} of ${checks.length} graded as a person would`);
process.exit(misses > 0 ? 1 : 0);
