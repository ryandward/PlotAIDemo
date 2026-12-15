/**
 * Runs one eval case through the real app.
 *
 * The goal of the eval is to score what a reader of the app would get, so a
 * case is not a reconstructed API call. It is the built frontend, served by
 * the production image, driven in a headless browser: the question is typed
 * into the advisor box, every approval the app asks for is clicked, and the
 * run ends when the advisor stops working. The agent loop, the stop check,
 * the illustrator and the R renderer are therefore the ones that ship.
 *
 * What the run did is read off the network, not the page: each model
 * response gives the tokens it used and the turn it produced, and each
 * render response gives a figure, which is saved as a PNG for the grader.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

export const APP_URL = process.env.EVAL_APP_URL ?? "http://127.0.0.1:8090";
const CHROME = process.env.EVAL_CHROME ?? "/usr/bin/google-chrome-stable";

/** The approvals the app asks for. The eval grants every one, as an engaged reader would. */
const APPROVALS = ["Run query", "Render heatmap", "Illustrate"];
/** How long the advisor must be idle, with nothing in flight, before the run counts as over. */
const IDLE_MS = 4000;
const FIGURE_WIDTH = 900;
const FIGURE_HEIGHT = 640;

let browserPromise = null;
function browser() {
  browserPromise ??= chromium.launch({ executablePath: CHROME });
  return browserPromise;
}

export async function closeBrowser() {
  if (!browserPromise) return;
  const b = await browserPromise;
  browserPromise = null;
  await b.close();
}

function fail(message, failureClass) {
  const error = new Error(message);
  error.failure_class = failureClass;
  return error;
}

/** Reads one streamed Messages response back into the message it carried. */
function parseStream(text) {
  const blocks = [];
  let model = null;
  let stopReason = null;
  const usage = {};
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    let event;
    try {
      event = JSON.parse(line.slice(5));
    } catch {
      continue;
    }
    if (event.type === "message_start") {
      model = event.message.model;
      Object.assign(usage, event.message.usage);
    } else if (event.type === "content_block_start") {
      const block = { ...event.content_block };
      if (block.type === "tool_use") block.json = "";
      blocks[event.index] = block;
    } else if (event.type === "content_block_delta") {
      const block = blocks[event.index];
      if (!block) continue;
      if (event.delta.type === "text_delta") block.text = (block.text ?? "") + event.delta.text;
      else if (event.delta.type === "input_json_delta") block.json += event.delta.partial_json;
    } else if (event.type === "message_delta") {
      stopReason = event.delta?.stop_reason ?? stopReason;
      Object.assign(usage, event.usage);
    } else if (event.type === "error") {
      throw fail(`stream error: ${JSON.stringify(event.error).slice(0, 300)}`, "error");
    }
  }
  for (const block of blocks) {
    if (block?.type !== "tool_use") continue;
    try {
      block.input = block.json ? JSON.parse(block.json) : {};
    } catch {
      block.input = { unparsed: block.json };
    }
    delete block.json;
  }
  return { model, stopReason, usage, content: blocks.filter(Boolean) };
}

const USAGE_KEYS = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];

function addUsage(total, usage) {
  for (const key of USAGE_KEYS) total[key] = (total[key] ?? 0) + (usage?.[key] ?? 0);
}

function textOf(content) {
  if (typeof content === "string") return content;
  return content.map((block) => (block.type === "text" ? block.text : JSON.stringify(block))).join("\n");
}

/** The turns a request added since the model last spoke: the question, tool results, follow-ups. */
function newUserTurns(messages) {
  let last = -1;
  messages.forEach((message, index) => {
    if (message.role === "assistant") last = index;
  });
  const turns = [];
  for (const message of messages.slice(last + 1)) {
    if (typeof message.content === "string") {
      turns.push({ role: "user", content: message.content });
      continue;
    }
    for (const block of message.content) {
      if (block.type === "tool_result") turns.push({ role: "tool_result", content: textOf(block.content ?? "") });
      else if (block.type === "text") turns.push({ role: "user", content: block.text });
    }
  }
  return turns;
}

/**
 * @param {{ id: string, prompt: string, view?: string }} input
 * @param {{ figureDir: string, figureRef: string, key: string, timeoutMs: number }} options
 */
export async function runAgentCase(input, { figureDir, figureRef, key, timeoutMs }) {
  mkdirSync(figureDir, { recursive: true });
  const context = await (await browser()).newContext({ viewport: { width: 1680, height: 1000 } });
  const page = await context.newPage();
  const started = Date.now();

  /** Every model call the app made, in the order it was sent. */
  const calls = [];
  const figures = [];
  const figureErrors = [];
  const pending = new Set();
  const reads = [];

  page.on("request", (request) => {
    if (request.url().includes("/api/claude/")) pending.add(request);
  });
  const settle = (request) => pending.delete(request);
  page.on("requestfailed", settle);
  page.on("requestfinished", settle);

  page.on("response", (response) => {
    const url = response.url();
    if (url.includes("/api/claude/")) {
      const order = calls.length;
      calls.push(null);
      reads.push(
        (async () => {
          const body = response.request().postDataJSON();
          const kind = body.stream ? "advisor" : body.output_config?.format ? "review" : "illustrator";
          const text = await response.text();
          if (!response.ok()) throw fail(`model request failed with HTTP ${response.status()}: ${text.slice(0, 300)}`, "error");
          const message = body.stream ? parseStream(text) : JSON.parse(text);
          calls[order] = {
            kind,
            request: body,
            model: message.model,
            usage: message.usage,
            stopReason: body.stream ? message.stopReason : message.stop_reason,
            content: message.content,
          };
        })(),
      );
    } else if (url.endsWith("/api/render")) {
      reads.push(
        (async () => {
          const title = response.request().postDataJSON()?.code?.slice(0, 80) ?? "";
          if (!response.ok()) {
            figureErrors.push((await response.text()).slice(0, 400));
            return;
          }
          const { plotIndex } = await response.json();
          const image = await context.request.get(
            `${APP_URL}/api/httpgd/plot?index=${plotIndex}&width=${FIGURE_WIDTH}&height=${FIGURE_HEIGHT}&renderer=png`,
          );
          if (!image.ok()) throw fail(`figure ${plotIndex} rendered but could not be fetched as PNG (HTTP ${image.status()})`, "error");
          const file = `${key}_fig${figures.length}.png`;
          writeFileSync(join(figureDir, file), await image.body());
          figures.push({ kind: "r", file, ref: `${figureRef}/${file}`, title });
        })(),
      );
    }
  });

  try {
    await page.goto(`${APP_URL}/#/${input.view ?? "expression"}`, { waitUntil: "networkidle" });
    const box = page.getByLabel("Message the advisor");
    await box.waitFor({ timeout: 20000 });
    // The box is one line, so a question the app builds with line breaks is sent with spaces.
    await box.fill(input.prompt.replace(/\s*\n\s*/g, " "));
    await page.getByRole("button", { name: "Send", exact: true }).click();

    let idleSince = null;
    for (;;) {
      if (Date.now() - started > timeoutMs) throw fail(`no end of run after ${Math.round(timeoutMs / 1000)} s`, "timeout");
      await page.waitForTimeout(300);

      let approved = false;
      for (const name of APPROVALS) {
        const button = page.locator(".advisor__transcript").getByRole("button", { name, exact: true });
        if ((await button.count()) > 0 && (await button.first().isEnabled())) {
          await button.first().click();
          approved = true;
          break;
        }
      }
      const busy =
        approved ||
        pending.size > 0 ||
        (await page.locator(".advisor__transcript .thinking, .advisor__transcript .tool-card__status[data-state='running']").count()) > 0 ||
        !calls.some((call) => call?.kind === "advisor");
      if (busy) {
        idleSince = null;
        continue;
      }
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= IDLE_MS) break;
    }
    await Promise.all(reads);

    const appError = page.locator(".advisor__transcript > .note[data-tone='error']");
    if ((await appError.count()) > 0) throw fail(`the app reported an error: ${(await appError.first().innerText()).slice(0, 300)}`, "error");

    // Heatmaps are drawn in the page, so they are captured from it.
    const heatmaps = page.locator(".advisor__transcript .tool-card .advisor__figure");
    for (let index = 0; index < (await heatmaps.count()); index++) {
      const file = `${key}_heat${index}.png`;
      await heatmaps.nth(index).scrollIntoViewIfNeeded();
      await heatmaps.nth(index).screenshot({ path: join(figureDir, file) });
      figures.push({ kind: "heatmap", file, ref: `${figureRef}/${file}`, title: "heatmap" });
    }

    const advisorCalls = calls.filter((call) => call.kind === "advisor");
    if (advisorCalls.length === 0) throw fail("the advisor never answered", "error");

    const models = [...new Set(calls.map((call) => call.model))];
    if (models.length !== 1) throw fail(`calls were served by more than one model: ${models.join(", ")}`, "serving_substitution");

    const usage = {};
    const tokensByKind = {};
    for (const call of calls) {
      addUsage(usage, call.usage);
      tokensByKind[call.kind] ??= {};
      addUsage(tokensByKind[call.kind], call.usage);
    }

    const transcript = [{ role: "system", content: textOf(advisorCalls[0].request.system ?? "") }];
    const toolCounts = {};
    let followUps = 0;
    for (const call of advisorCalls) {
      for (const turn of newUserTurns(call.request.messages)) {
        if (turn.role === "user" && turn.content.startsWith("(Automatic follow-up")) followUps++;
        transcript.push(turn);
      }
      for (const block of call.content) {
        if (block.type === "text" && block.text.trim() !== "") transcript.push({ role: "assistant", content: block.text });
        else if (block.type === "tool_use") {
          toolCounts[block.name] = (toolCounts[block.name] ?? 0) + 1;
          transcript.push({ role: "tool_call", name: block.name, content: JSON.stringify(block.input, null, 2) });
        }
      }
    }
    const last = advisorCalls[advisorCalls.length - 1];
    const reply = last.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    if (figures.length > 0) {
      const lastTurn = transcript[transcript.length - 1];
      lastTurn.attachments = figures.map((figure) => ({ kind: "image", ref: figure.ref, alt: figure.kind }));
    }
    const illustratorRejects = calls.filter(
      (call) => call.kind === "illustrator" && textOf(call.content).trim().startsWith("REJECT:"),
    ).length;

    return {
      output: reply,
      transcript,
      model: models[0],
      usage,
      stop_reason: last.stopReason,
      figures,
      counts: {
        advisor_calls: advisorCalls.length,
        tool_calls: Object.values(toolCounts).reduce((sum, n) => sum + n, 0),
        notes: toolCounts.write_note ?? 0,
        figure_requests: (toolCounts.request_figure ?? 0) + (toolCounts.show_heatmap ?? 0),
        figures: figures.length,
        figure_errors: figureErrors.length + illustratorRejects,
        follow_ups: followUps,
      },
      meta: { tools: toolCounts, tokens_by_kind: tokensByKind, figure_errors: figureErrors, wall_s: (Date.now() - started) / 1000 },
    };
  } finally {
    await context.close();
  }
}
