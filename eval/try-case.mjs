/**
 * Runs and grades one case by id and prints what happened. For debugging the
 * runner or looking closely at one question; the scored passes go through
 * run-eval.mjs.
 *
 *   node eval/try-case.mjs typed-k27ac-se
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closeBrowser, runAgentCase } from "./agent-run.mjs";
import { gradeRun } from "./grade.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const id = process.argv[2];
const outDir = process.argv[3] ?? join(here, "..", ".claude", "hillclimb", "plots", "pilot");
const cases = readFileSync(join(here, "cases.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const input = cases.find((candidate) => candidate.id === id);
if (!input) {
  console.error(`no case with id '${id}'. Known ids: ${cases.map((candidate) => candidate.id).join(", ")}`);
  process.exit(2);
}

try {
  const figureDir = join(outDir, "figs");
  const run = await runAgentCase(input, { figureDir, figureRef: "pilot/figs", key: id, timeoutMs: 14 * 60 * 1000 });
  const graded = await gradeRun(input, run, figureDir);
  console.log(JSON.stringify({ id, model: run.model, stop_reason: run.stop_reason, counts: run.counts, usage: run.usage, wall_s: Math.round(run.meta.wall_s), tools: run.meta.tools, tokens_by_kind: run.meta.tokens_by_kind, figure_errors: run.meta.figure_errors, figures: run.figures.map((figure) => figure.file), grade: graded.grade, explanation: graded.explanation, judge_usage: graded.judge_usage }, null, 1));
  console.log("\n--- reply ---\n" + run.output);
} finally {
  await closeBrowser();
}
