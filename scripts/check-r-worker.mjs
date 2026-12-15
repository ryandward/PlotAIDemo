/**
 * Checks that one bad R job costs only itself.
 *
 * Every R statistic and every figure in the app goes through a single R
 * process behind a queue in server.js. This starts the real server on a spare
 * port with a short job timeout and proves three things about that queue:
 * a job that runs too long is stopped and the jobs waiting behind it still
 * run; slow jobs never add up to R being switched off; and after R crashes
 * three times in a row it comes back by itself.
 *
 *   node scripts/check-r-worker.mjs
 */

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 3190;
const TIMEOUT_MS = 4000;
const COOLDOWN_MS = 3000;
const server = spawn("node", ["server.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(PORT), R_JOB_TIMEOUT_MS: String(TIMEOUT_MS), R_COOLDOWN_MS: String(COOLDOWN_MS) },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (chunk) => (log += chunk));
server.stderr.on("data", (chunk) => (log += chunk));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function rstat(code) {
  const started = Date.now();
  const res = await fetch(`http://127.0.0.1:${PORT}/api/rstat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sql: "SELECT 1 AS x", code }),
  });
  const text = await res.text();
  return { ok: res.ok, text, seconds: (Date.now() - started) / 1000 };
}
const QUICK = "cat(nrow(df) + 41)";
const SLOW = `Sys.sleep(${(TIMEOUT_MS / 1000) * 3})`;
const CRASH = "quit(save = 'no', status = 3)";

let failures = 0;
function check(name, pass, detail) {
  if (!pass) failures++;
  console.log(`${pass ? "ok  " : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

try {
  for (let i = 0; i < 120 && !log.includes("R worker: ready"); i++) await sleep(250);
  const first = await rstat(QUICK);
  check("a quick job runs", first.ok && first.text.includes("42"), first.text.slice(0, 80));

  // One slow job with three quick ones queued behind it.
  const slow = rstat(SLOW);
  await sleep(200);
  const waiting = [rstat(QUICK), rstat(QUICK), rstat(QUICK)];
  const stopped = await slow;
  check("a job that runs too long is stopped", !stopped.ok && /ran longer than/.test(stopped.text), `${stopped.seconds.toFixed(1)} s: ${stopped.text.slice(0, 90)}`);
  const after = await Promise.all(waiting);
  check("the jobs waiting behind it still run", after.every((job) => job.ok && job.text.includes("42")), after.map((job) => (job.ok ? "ran" : job.text.slice(0, 60))).join(", "));

  // Slow jobs must never add up to R being switched off.
  for (let i = 0; i < 4; i++) await rstat(SLOW);
  const stillOn = await rstat(QUICK);
  check("five slow jobs in total leave R on", stillOn.ok && stillOn.text.includes("42"), stillOn.text.slice(0, 80));

  // A crash between successes does not count towards the limit.
  for (let i = 0; i < 4; i++) {
    await rstat(CRASH);
    await sleep(900);
    const next = await rstat(QUICK);
    if (!next.ok) {
      check("a crash followed by a success does not count towards the limit", false, `after crash ${i + 1}: ${next.text.slice(0, 80)}`);
      break;
    }
    if (i === 3) check("a crash followed by a success does not count towards the limit", true);
  }

  // Three crashes in a row rest R, and it comes back without a restart of the server.
  const crashes = [];
  for (let i = 0; i < 3; i++) {
    crashes.push(await rstat(CRASH));
    await sleep(900);
  }
  const resting = await rstat(QUICK);
  check("three crashes in a row rest R", !resting.ok && /disabled|unavailable/.test(resting.text), resting.text.slice(0, 80));
  await sleep(COOLDOWN_MS + 1500);
  const back = await rstat(QUICK);
  check("R comes back by itself after resting", back.ok && back.text.includes("42"), back.text.slice(0, 80));
} finally {
  server.kill();
}
console.log(failures === 0 ? "all checks passed" : `${failures} check(s) failed`);
if (failures > 0) console.log("--- server log ---\n" + log.split("\n").filter((line) => /R worker|Rstat/.test(line)).slice(-25).join("\n"));
process.exit(failures === 0 ? 0 : 1);
