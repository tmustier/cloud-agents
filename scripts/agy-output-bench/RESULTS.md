# How much of a long tool output should an Antigravity agent see?

Run on 2 January 2027 in an Antigravity sandbox, with agy 1.6.7, Gemini 4 Neon and medium effort (as in production). The
results are in `results.jsonl`, the chart is `results.png`, and `analyze.py results.jsonl` prints the tables.

## What agy does

- A tool result over 10,240 bytes is cut to 4,950 bytes from the start and 4,950 from the end. A header gives the path
  of the whole output (`brain/<session>/.system_generated/steps/N/output.txt`).
- A PostToolUse hook's `overwriteResult` is cut again to its first **49,152 bytes**, with no path and
  "NOTE: The output was truncated because it was too long. Use a more targeted query…". So no hook can show more than
  ~48 KB, and one that keeps the end (as Pi does) loses that end if it goes over. Pi's own 50 KB is not possible under agy.

## Design

- 23 tasks with known answers, graded by code. Each needs something from a long output of a realistic kind. Where it
  sits: the middle (13), spread over it (2), the start (2), the end (2), the whole output (3), or nowhere, a short output (1).
  Kinds: test runs (Go style and pytest style), builds, a linter, `git log -p`, grep over minified bundles, logs, a long
  runbook, `git diff`, and stand-ins for our MCP tools (`agents_list`, `agent_transcript`, `tool_search` plus `call_tool`).
  Fix tasks pass only when the hidden check passes and the tests are untouched.
- Five treatments: agy as shipped; shipped plus a system-prompt note on the spill file; agy's preview plus up to 4 KB of
  the left-out lines that mention an error or failure (`signal`); a hook at 40,000 characters split 20/80 (Gemini CLI's
  rule); and a hook keeping the last 48,000 bytes or 2,000 lines (Pi's bash rule, within agy's limit).
- Two contexts: a fresh session, and one that first read a ~150K-token handover, so that the task starts at about 200K
  tokens (the fleet's mean Antigravity context is 240K).
- Every task and seed was run under all five treatments (paired), in random order, 6 at a time: 3 or 4 seeds fresh and
  2 loaded, 590 trials. A run had the same workspace for every treatment.

## Results

| Treatment | Correct | Cost vs shipped, fresh | Cost, loaded | Time, fresh |
|---|---|---|---|---|
| As shipped | 116/118 (98%) | — | — | — |
| + prompt note | 118/118 | +1% [−4, +5] | +4% [0, +8] | +1% [−4, +6] |
| + error lines | 117/118 | −1% [−6, +3] | 0% [−4, +3] | −5% [−10, +1] |
| Hook 40K, 20/80 | 118/118 | **+20%** [+14, +26] | **+13%** [+8, +19] | −6% [−12, −1] |
| Hook 48K, tail | 117/118 | **+27%** [+20, +33] | **+15%** [+9, +22] | −8% [−13, −1] |

Ratios of means over paired trials, with bootstrap 95% intervals; cost at Gemini 4 Neon's API prices ($3, $0.15 cached,
$15 output per million tokens). Cache hit rates were the same under every treatment (73% fresh, 97–99% loaded).

- **Success does not depend on the treatment.** The four failures were all on one task (name the slowest test): twice
  as shipped, once with error lines, once with the tail hook. In each, the agent's own script parsed the durations wrongly,
  and the same task passed under the other treatments. Against as shipped, the 40K hook won 2 of 118 paired runs and the tail hook 1, and neither lost
  one (sign test p ≥ 0.5). With 118 pairs, a hook's gain in success is at most about 6 points (95% bound).
- **Why:** when agy cuts something the agent needs, Gemini 4 Neon reads the spill file: 44 reads after 40 cuts as
  shipped, fresh; 31 after 29 loaded. It greps it, or writes a short Python script over it. With the whole output needed
  (diff review, counting error codes, required steps in a runbook) it went straight to scripts, under every treatment.
- **What the hooks buy:** one spill-file read fewer in about half the tasks that needed the cut part, and about 1.5 s
  (6–8%) in a fresh session, nothing measurable in a full one. What they cost: 20–27% more per task where long outputs
  dominate, because the restored text is new input once and is then re-read from cache on every later call.

## In the fleet (27 December to 2 January)

- 949 Antigravity tool results were cut. Their full sizes: 46% under 20 KB, 73% under 40 KB, 80% under 50 KB, 10% over
  100 KB.
- A hook at 40K would have added ~3.9M uncached and ~100M cached tokens, about $27 at API prices on $729 (+4%), and
  ~2% more context growth (about one more compaction than the 46 near the window). The 48K tail: ~+4%.
- In 35 cuts sampled at random, about half lost nothing needed (git progress, passing test runs, summaries at the end).
  About a third were followed by the agent getting what it needed: 4 read the spill file and 8 ran a narrower command.
  About one in six can't be judged from the transcript.

## How sure

- Sure that, for Gemini 4 Neon on tasks like these, agy's own cut loses no correctness that a hook would win back, and
  that a hook costs 13–27% more per task where long outputs dominate. 590 trials, paired, with tight intervals on cost.
- Less sure about hard cases that these tasks may not cover: a needed fact with no word to grep for, in a very long
  session, or the model not noticing that something is missing. The one task like that (the slowest test) failed about
  as often under every treatment.
- Only Gemini 4 Neon at medium effort, and agy 1.6.7. Another model or version could use the spill file less.
- The benchmark used a shorter system prompt than production, about 13K tokens at the first call rather than 34K.

Running it used about 46 points of the plan's 5-hour Gemini limit and 12 points of the weekly one.
