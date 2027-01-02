#!/usr/bin/env python3
"""Summarises the benchmark's results: python3 analyze.py <results dir or summary.jsonl> [out.json]"""
import json, math, os, random, sys
from collections import defaultdict

ARMS = ["ship", "note", "signal", "g40", "tail48", "pi50", "full"]
PRICE = {"input": 3.0, "cached": 0.15, "output": 15.0}  # Gemini 4 Neon, $ per million tokens


def load(path):
    rows = []
    if os.path.isdir(path):
        for f in sorted(os.listdir(path)):
            if f.endswith(".json"):
                rows.append(json.load(open(os.path.join(path, f))))
    else:
        rows = [json.loads(l) for l in open(path) if l.strip()]
    return rows


def wilson(k, n, z=1.96):
    if n == 0:
        return (float("nan"),) * 3
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return p, c - h, c + h


def binom_two_sided(k, n):
    """Exact two-sided sign test p-value for k successes of n at p=0.5."""
    if n == 0:
        return 1.0
    pk = [math.comb(n, i) / 2**n for i in range(n + 1)]
    return min(1.0, sum(p for p in pk if p <= pk[k] + 1e-12))


def cost(r):
    t = r["metrics"]["tokens"]
    return (t.get("input_tokens", 0) * PRICE["input"] + t.get("cache_read_tokens", 0) * PRICE["cached"] + t.get("output_tokens", 0) * PRICE["output"]) / 1e6


def valid(r):
    # A trial that never reached the model says nothing about the treatment.
    return r["metrics"]["modelCalls"] > 0


def boot_ratio(pairs, n=4000, seed=1):
    """Geometric-mean ratio arm/ship over paired blocks, with a bootstrap 95% interval."""
    logs = [math.log(a / b) for a, b in pairs if a > 0 and b > 0]
    if not logs:
        return None
    rnd = random.Random(seed)
    means = sorted(sum(rnd.choice(logs) for _ in logs) / len(logs) for _ in range(n))
    m = sum(logs) / len(logs)
    return math.exp(m), math.exp(means[int(0.025 * n)]), math.exp(means[int(0.975 * n)])


def main():
    rows = [r for r in load(sys.argv[1])]
    ctx = os.environ.get("CTX")
    if ctx:
        rows = [r for r in rows if r.get("ctx", "fresh") == ctx]
    out_path = sys.argv[2] if len(sys.argv) > 2 else None
    bad = [r for r in rows if not valid(r)]
    rows = [r for r in rows if valid(r)]
    arms = [a for a in ARMS if any(r["arm"] == a for r in rows)]
    print(f"{len(rows)} trials reached the model ({len(bad)} did not: {sorted(set((r.get('error') or '')[:60] for r in bad))})\n")

    def metric(r, k):
        m = r["metrics"]
        t = m["tokens"]
        return {
            "prompt": t.get("input_tokens", 0) + t.get("cache_read_tokens", 0),
            "uncached": t.get("input_tokens", 0),
            "output": t.get("output_tokens", 0),
            "calls": m["modelCalls"],
            "tools": m["toolCalls"],
            "seconds": r["seconds"],
            "cost": cost(r),
            "peak": m["peakPrompt"],
            "reruns": m["reruns"],
            "spill": m["spillReads"],
            "shown": m["resultChars"],
        }[k]

    summary = {"arms": {}, "tasks": {}, "pairs": {}}
    print("arm      n   correct  95% CI          prompt tok  uncached  out   calls  secs   $/trial  reruns spill")
    for a in arms:
        rs = [r for r in rows if r["arm"] == a]
        k = sum(r["correct"] for r in rs)
        p, lo, hi = wilson(k, len(rs))
        mean = lambda key: sum(metric(r, key) for r in rs) / len(rs)
        summary["arms"][a] = {"n": len(rs), "correct": k, "rate": p, "lo": lo, "hi": hi, **{key: mean(key) for key in ["prompt", "uncached", "output", "calls", "tools", "seconds", "cost", "peak", "reruns", "spill", "shown"]}}
        s = summary["arms"][a]
        print(f"{a:7} {len(rs):3}  {k:3} {p:5.0%}  [{lo:4.0%}, {hi:4.0%}]  {s['prompt']:10.0f} {s['uncached']:9.0f} {s['output']:5.0f} {s['calls']:6.1f} {s['seconds']:5.0f}  {s['cost']:7.3f} {s['reruns']:6.2f} {s['spill']:5.2f}")

    print("\nCorrect by task (k/n per arm):")
    tasks = sorted(set(r["task"] for r in rows), key=lambda t: (next(r["where"] for r in rows if r["task"] == t), t))
    print(f"{'task':22} {'where':7} " + " ".join(f"{a:>7}" for a in arms))
    for t in tasks:
        cells = []
        summary["tasks"][t] = {"where": next(r["where"] for r in rows if r["task"] == t)}
        for a in arms:
            rs = [r for r in rows if r["task"] == t and r["arm"] == a]
            k = sum(r["correct"] for r in rs)
            summary["tasks"][t][a] = {"k": k, "n": len(rs), "prompt": sum(metric(r, "prompt") for r in rs) / max(1, len(rs)), "seconds": sum(r["seconds"] for r in rs) / max(1, len(rs)), "calls": sum(metric(r, "calls") for r in rs) / max(1, len(rs))}
            cells.append(f"{k}/{len(rs)}".rjust(7))
        print(f"{t:22} {summary['tasks'][t]['where']:7} " + " ".join(cells))

    blocks = defaultdict(dict)
    for r in rows:
        blocks[(r["task"], r["rep"], r["seed"], r.get("ctx", "fresh"))][r["arm"]] = r
    print("\nPaired with ship (same task and seed): discordant pairs, sign test, and ratios of means over pairs")
    print("arm      pairs  arm-only ship-only  p      prompt ratio [95%]      cost ratio [95%]       time ratio [95%]")
    for a in arms:
        if a == "ship":
            continue
        pairs = [(b[a], b["ship"]) for b in blocks.values() if a in b and "ship" in b]
        win = sum(1 for x, s in pairs if x["correct"] and not s["correct"])
        lose = sum(1 for x, s in pairs if s["correct"] and not x["correct"])
        pv = binom_two_sided(win, win + lose)
        pr = boot_ratio([(metric(x, "prompt"), metric(s, "prompt")) for x, s in pairs])
        cr = boot_ratio([(metric(x, "cost"), metric(s, "cost")) for x, s in pairs])
        tr = boot_ratio([(metric(x, "seconds"), metric(s, "seconds")) for x, s in pairs])
        summary["pairs"][a] = {"n": len(pairs), "win": win, "lose": lose, "p": pv, "prompt": pr, "cost": cr, "time": tr}
        f = lambda v: f"{v[0]:.2f} [{v[1]:.2f}, {v[2]:.2f}]" if v else "-"
        print(f"{a:7} {len(pairs):5}  {win:8} {lose:9}  {pv:5.3f}  {f(pr):22} {f(cr):22} {f(tr)}")

    for group, wheres in [("info needed from the part agy cuts (middle, spread)", {"middle", "spread"}), ("info at the start, the end, or short output", {"start", "end", "none"})]:
        print(f"\n{group}:")
        for a in arms:
            rs = [r for r in rows if r["arm"] == a and r["where"] in wheres]
            k = sum(r["correct"] for r in rs)
            p, lo, hi = wilson(k, len(rs))
            c = sum(cost(r) for r in rs) / max(1, len(rs))
            print(f"  {a:7} {k:3}/{len(rs):3} {p:5.0%} [{lo:4.0%}, {hi:4.0%}]  ${c:.3f}/trial")
            summary.setdefault("groups", {}).setdefault(group, {})[a] = {"k": k, "n": len(rs), "rate": p, "lo": lo, "hi": hi, "cost": c}

    if out_path:
        json.dump(summary, open(out_path, "w"), indent=1)


if __name__ == "__main__":
    main()
