#!/usr/bin/env node
// PostToolUse hook for the benchmark. agy gives it the result it shortened; it gives back what the trial's arm shows.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = process.env.BENCH_ROOT ?? "/root/bench";
let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  let event = {};
  try {
    event = JSON.parse(raw);
  } catch {}
  const reply = (out, note) => {
    process.stdout.write(JSON.stringify(out));
    if (note) {
      try {
        appendFileSync(join(ROOT, "hooklog", `${note.trial}.jsonl`), `${JSON.stringify(note)}\n`);
      } catch {}
    }
  };
  const cwd = String(event.cwd ?? event.workspace ?? process.cwd());
  const trial = basename(cwd);
  const armFile = join(ROOT, "arms", `${trial}.json`);
  if (!existsSync(armFile)) return reply({});
  const { arm: trialArm, phase } = JSON.parse(readFileSync(armFile, "utf8"));
  const arm = phase === "warmup" ? "warmup" : trialArm;
  const result = typeof event.result === "string" ? event.result : "";
  const tool = String(event.toolCall?.name ?? "");
  const spill = /full output in a file at file:\/\/(\S+?output\.txt)/.exec(result)?.[1];
  const base = { trial, arm, tool, shownBefore: result.length, keys: Object.keys(event) };
  if (!spill) return reply({}, { ...base, cut: false });
  let full;
  try {
    full = readFileSync(spill, "utf8");
  } catch (error) {
    return reply({}, { ...base, cut: true, error: String(error) });
  }
  const shown = show(arm, full, result, spill, tool);
  if (shown === undefined) return reply({}, { ...base, cut: true, full: full.length, shown: result.length });
  return reply({ overwriteResult: shown }, { ...base, cut: true, full: full.length, shown: shown.length });
});

const header = (spill) =>
  `The tool's output was truncated due to being too long. You can find the full output in a file at file://${spill}.\n\nHere is a preview with the middle of the output truncated:\n`;

function headTail(full, spill, headChars, tailChars) {
  if (full.length <= headChars + tailChars) return full;
  const head = full.slice(0, headChars);
  const tail = full.slice(full.length - tailChars);
  const cut = Buffer.byteLength(full) - Buffer.byteLength(head) - Buffer.byteLength(tail);
  return `${header(spill)}${head}\n<truncated ${cut} of ${Buffer.byteLength(full)} bytes from the middle of the output>\n${tail}`;
}

/**
 * Pi's bash keeps the last 2,000 lines or 50 KB and says where the rest is; its read keeps the start. agy cuts any
 * result a hook gives back to its first 49,152 bytes, so this keeps 48,000 bytes, which gets through whole.
 */
function piStyle(full, spill, keepEnd) {
  const lines = full.split("\n");
  const maxBytes = 48_000;
  const maxLines = 2000;
  if (lines.length <= maxLines && Buffer.byteLength(full) <= maxBytes) return full;
  const picked = [];
  let bytes = 0;
  const order = keepEnd ? [...lines.keys()].reverse() : [...lines.keys()];
  for (const i of order) {
    const b = Buffer.byteLength(lines[i]) + 1;
    if (picked.length >= maxLines || bytes + b > maxBytes) break;
    picked.push(i);
    bytes += b;
  }
  picked.sort((a, b) => a - b);
  const first = picked[0] + 1;
  const last = picked.at(-1) + 1;
  const body = picked.map((i) => lines[i]).join("\n");
  return `${body}\n\n[Showing lines ${first}-${last} of ${lines.length}. Full output: ${spill}]`;
}

const SIGNAL = /\b(error|errors|fail|failed|failure|failing|exception|traceback|panic|fatal|assert|assertion)\b|✗|✘|×|--- FAIL/i;

/** agy's own preview, and after it the lines of the part it left out that mention an error or a failure. */
function withSignal(full, agyPreview, spill) {
  const intro = agyPreview.indexOf("truncated:\n");
  const marker = /\n<truncated \d+ of \d+ bytes[^>]*>\n/.exec(agyPreview);
  if (intro < 0 || !marker) return undefined;
  const head = agyPreview.slice(intro + "truncated:\n".length, marker.index);
  const tail = agyPreview.slice(marker.index + marker[0].length);
  const middle = full.slice(head.length, Math.max(head.length, full.length - tail.length));
  const firstLine = head.split("\n").length;
  const lines = middle.split("\n");
  const picked = [];
  let bytes = 0;
  const budget = 4096;
  for (let i = 0; i < lines.length && bytes < budget; i++) {
    if (!SIGNAL.test(lines[i])) continue;
    for (let k = Math.max(0, i - 2); k < Math.min(lines.length, i + 4) && bytes < budget; k++) {
      if (picked.length && picked.at(-1).k >= k) continue;
      const text = lines[k].length > 400 ? `${lines[k].slice(0, 400)}…` : lines[k];
      picked.push({ k, text: `${firstLine + k - 1}: ${text}` });
      bytes += text.length + 8;
    }
  }
  if (picked.length === 0) return undefined;
  return `${agyPreview}\n\nLines from the part left out that mention an error or a failure, with two lines before and three after (line numbers of the full output in ${spill}):\n${picked.map((p) => p.text).join("\n")}`;
}

function show(arm, full, agyPreview, spill, tool) {
  switch (arm) {
    case "ship":
    case "note":
      return undefined;
    case "signal":
      return withSignal(full, agyPreview, spill);
    case "g40":
      return headTail(full, spill, 8_000, 32_000);
    case "tail48":
      return piStyle(full, spill, tool === "run_command");
    case "warmup":
      return full;
    default:
      return undefined;
  }
}
