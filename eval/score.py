#!/usr/bin/env python3
"""Recomputes a variant's scores from its raw rows.

    python3 eval/score.py baseline v1

Means are over status-ok rows. Cost is each row's tokens at list price for the
model that served it, plus the judge. Nothing here is read from an aggregate.
"""
import json, sys, os, math
FLOW = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".claude", "hillclimb", "plots")
PRICE = {"claude-sonnet-5-5": (2.0, 10.0), "claude-opus-5-5": (4.0, 20.0)}
METRICS = ["delivered", "drew", "relevant", "readable", "finding_visible", "answered", "useful_figs", "notes", "fig_errors"]

def cost(model, usage):
    if not model or not usage: return 0.0
    cin, cout = PRICE[model]
    return (usage.get("input_tokens", 0) * cin + usage.get("cache_creation_input_tokens", 0) * cin * 1.25
            + usage.get("cache_read_input_tokens", 0) * cin * 0.1 + usage.get("output_tokens", 0) * cout) / 1e6

def rows(variant):
    path = os.path.join(FLOW, variant, "results.jsonl")
    return [json.loads(line) for line in open(path) if line.strip()]

def errors(variant):
    path = os.path.join(FLOW, variant, "errors.jsonl")
    return [json.loads(line) for line in open(path) if line.strip()] if os.path.exists(path) else []

state = json.load(open(os.path.join(FLOW, "_state.json")))
splits = {"test": set(state["test_ids"]), "train": set(state["train_ids"])}
variants = sys.argv[1:] or ["baseline"]
data = {v: rows(v) for v in variants}

def mean(xs): return sum(xs) / len(xs) if xs else float("nan")

print(f"{'':16}" + "".join(f"{v + ' ' + s:>16}" for v in variants for s in ("test", "train")))
for metric in METRICS:
    line = f"{metric:16}"
    for v in variants:
        for split in ("test", "train"):
            ok = [r for r in data[v] if r["prompt_id"] in splits[split] and r.get("status", "ok") == "ok"]
            line += f"{mean([r['grade'][metric] for r in ok]):16.2f}"
    print(line)
for label, fn in [("cost $/question", lambda r: cost(r["model"], r["usage"]) + cost(r.get("judge_model"), r.get("judge_usage"))),
                  ("latency s", lambda r: r["latency_s"]), ("model calls", lambda r: r["advisor_calls"]),
                  ("tool calls", lambda r: r["tool_calls"]), ("follow-ups", lambda r: r["follow_ups"])]:
    line = f"{label:16}"
    for v in variants:
        for split in ("test", "train"):
            line += f"{mean([fn(r) for r in data[v] if r['prompt_id'] in splits[split]]):16.2f}"
    print(line)
for v in variants:
    spend = sum(cost(r["model"], r["usage"]) + cost(r.get("judge_model"), r.get("judge_usage")) for r in data[v])
    spend += sum(cost(e.get("model"), e.get("usage")) + cost(e.get("judge_model"), e.get("judge_usage")) for e in errors(v))
    n_test = len([r for r in data[v] if r["prompt_id"] in splits["test"]])
    print(f"{v}: {len(data[v])} rows ({n_test} test), {len(errors(v))} failed attempts, statuses {sorted(set(r.get('status', 'ok') for r in data[v]))}, spend ${spend:.2f}")

if len(variants) == 2:
    a, b = variants
    for split in ("test", "train"):
        ia = {r["prompt_id"]: r["grade"]["delivered"] for r in data[a] if r["prompt_id"] in splits[split]}
        ib = {r["prompt_id"]: r["grade"]["delivered"] for r in data[b] if r["prompt_id"] in splits[split]}
        both = sorted(set(ia) & set(ib))
        diffs = [ib[k] - ia[k] for k in both]
        gained = [k for k in both if ib[k] > ia[k]]; lost = [k for k in both if ib[k] < ia[k]]
        d = mean(diffs)
        sd = math.sqrt(sum((x - d) ** 2 for x in diffs) / (len(diffs) - 1)) if len(diffs) > 1 else float("nan")
        half = 1.96 * sd / math.sqrt(len(diffs)) if diffs else float("nan")
        print(f"delivered, {split}, paired over {len(both)} questions: {a} {mean([ia[k] for k in both]):.2f} -> {b} {mean([ib[k] for k in both]):.2f}, difference {d:+.2f} (95% CI half-width {half:.2f}); gained {len(gained)}, lost {len(lost)}")
