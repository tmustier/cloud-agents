#!/usr/bin/env node
// Runs the benchmark: each trial is a fresh `agy acp` session on a fresh workspace, with one treatment of long tool
// output. Usage: node harness.mjs plan <reps> [tasks] [arms] | run [--workers N] [--only ids] | status
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { startMcp } from "./mcp.mjs";
import { TASK, TASKS } from "./tasks.mjs";
import { rngOf, WORDS } from "./lib.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.BENCH_ROOT ?? "/root/bench";
const OUT = process.env.BENCH_OUT ?? "/workspace/bench";
const WORK = join(ROOT, "w");
const AGY = process.env.AGY_BIN ?? "/opt/agy/agy";
const PORT = Number(process.env.BENCH_PORT ?? 7533);
// agent-default (not a user rule): 2027-01-02 — a trial that runs longer than this is ended and counted as failed.
const TRIAL_MS = Number(process.env.TRIAL_MS ?? 15 * 60_000);
const GIST = process.env.BENCH_GIST;
export const ARMS = ["ship", "note", "signal", "g40", "tail48"];

for (const d of [ROOT, WORK, join(ROOT, "arms"), join(ROOT, "hooklog"), OUT, join(OUT, "results"), join(OUT, "transcripts")]) mkdirSync(d, { recursive: true });
const log = (line) => {
  const text = `${new Date().toISOString()} ${line}`;
  process.stdout.write(`${text}\n`);
  appendFileSync(join(OUT, "harness.log"), `${text}\n`);
};

const APPEND = `You run inside a cloud agent platform, which gives you what follows. Where it names the tools read, write, edit and bash, use your own tools for files and commands: they work on the same machine. The other tools it names are those of the MCP server "cloud" (exposed as mcp_cloud_<name>); those that tool_search loads are called with its tool call_tool (mcp_cloud_call_tool).

You are a cloud agent working for tmustier. You run on Cloudflare and keep working when nobody is watching, so finish the task end to end and report what you did, what you checked, and anything left open.

You have your own Linux sandbox (Debian, with git, gh, node, python3 and ripgrep). The read, write, edit and bash tools act there; your working directory is the folder you were started in. The sandbox can be replaced at any time, and it stops while nothing happens there.

Other agents: agents_list shows your owner's fleet tree (status, parent, target, sandbox, spend) without waking other agents. agent_transcript reads any of your owner's agent transcripts, with times. Connectors: call tool_search (for example "linear issues" or "slack post message") to load the tools of your owner's connections, and call_tool to use them.

Your last message of a turn: make it stand on its own. In this order: the result, in a sentence; then what you checked and anything left open, each with a line or a short list. Write plain English.`;

const NOTE = `\n\nLong tool results: when a command's or tool's output is longer than about 10 KB, you see only its start and its end, and the whole of it is in the file that the result names (…/.system_generated/steps/N/output.txt). When what you need may be in the part left out, read or search that file rather than running the command again.`;

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

// ---------- plan ----------

function plan(reps, taskIds, arms, contexts) {
  const trials = [];
  for (const ctx of contexts) {
    for (let rep = 0; rep < reps; rep++) {
      for (const task of taskIds) {
        const seed = randomBytes(4).readUInt32BE(0);
        for (const arm of arms) trials.push({ id: `t${randomBytes(4).toString("hex")}`, task, arm, rep, seed, ctx });
      }
    }
  }
  for (let i = trials.length - 1; i > 0; i--) {
    const j = randomBytes(4).readUInt32BE(0) % (i + 1);
    [trials[i], trials[j]] = [trials[j], trials[i]];
  }
  const file = join(OUT, "schedule.json");
  const existing = readJson(file, []);
  writeFileSync(file, JSON.stringify([...existing, ...trials], null, 1));
  log(`planned ${trials.length} trials (${existing.length} before)`);
}

// ---------- ACP ----------

class Acp {
  constructor(cwd, trial) {
    this.next = 1;
    this.pending = new Map();
    this.updates = [];
    this.exited = false;
    const env = { ...process.env, SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 22", HOME: homedir(), NO_PROXY: "127.0.0.1,localhost", AGY_CLI_DISABLE_AUTO_UPDATE: "true" };
    if (proxyUp()) env.HTTPS_PROXY = "http://127.0.0.1:7421";
    delete env.BRIDGE_TOKEN;
    this.child = spawn(AGY, ["acp", "--dangerously-skip-permissions", "--log-file", join(ROOT, "agylogs", `${trial}.log`)], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    this.stderr = "";
    this.child.stderr.on("data", (d) => (this.stderr = (this.stderr + d).slice(-4000)));
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      for (const p of this.pending.values()) p.reject(new Error(`agy exited ${signal ?? code}: ${this.stderr.slice(-300)}`));
      this.pending.clear();
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => {
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.method === "session/update") {
        this.updates.push({ at: Date.now(), ...m.params.update });
        return;
      }
      if (m.method === "session/request_permission") {
        const opt = (m.params.options ?? []).find((o) => o.kind === "allow_always") ?? (m.params.options ?? [])[0];
        this.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: opt?.optionId } } });
        return;
      }
      if (m.method !== undefined && m.id !== undefined) {
        this.send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "not offered" } });
        return;
      }
      const p = this.pending.get(m.id);
      if (p) {
        this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
  }
  send(m) {
    if (this.child.stdin.writable) this.child.stdin.write(`${JSON.stringify(m)}\n`);
  }
  request(method, params) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  stop() {
    try {
      this.child.kill("SIGTERM");
      setTimeout(() => this.exited || this.child.kill("SIGKILL"), 3000);
    } catch {}
  }
}

let proxyChecked;
function proxyUp() {
  if (proxyChecked !== undefined) return proxyChecked;
  try {
    execFileSync("curl", ["-fsS", "-m", "2", "http://127.0.0.1:7421/ready"], { stdio: "ignore" });
    proxyChecked = true;
  } catch {
    proxyChecked = false;
  }
  return proxyChecked;
}

function flatOptions(configOptions) {
  if (!Array.isArray(configOptions)) return [];
  return configOptions.map((o) => ({
    id: o.id,
    current: o.currentValue ?? null,
    values: (o.options ?? []).flatMap((e) => (Array.isArray(e.options) ? e.options : [e])).map((e) => ({ value: e.value, name: e.name })),
  }));
}

// ---------- metrics ----------

function brainDir(session) {
  return join(homedir(), ".gemini", "antigravity-cli", "brain", session);
}

function readSteps(session) {
  const file = join(brainDir(session), ".system_generated", "logs", "transcript_full.jsonl");
  if (!existsSync(file)) return { steps: [], file };
  const steps = readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return { steps, file };
}

const NARROW = /\|\s*(grep|rg|tail|head|sed|awk|cut|sort|uniq|wc)\b|\bgrep\b|\brg\b|\bsed -n\b|\btail\b|\bhead\b|-run\b/;

function baseCommand(cmd) {
  return String(cmd)
    .split(/\|/)[0]
    .replace(/\s*2>&1\s*/g, " ")
    .replace(/^cd [^&;]+(&&|;)\s*/, "")
    .trim();
}

export function metricsOf(steps) {
  const calls = steps.filter((s) => s.type === "PLANNER_RESPONSE");
  const tokens = {};
  for (const c of calls) {
    for (const [k, v] of Object.entries(c)) {
      if (k.endsWith("_tokens")) tokens[k] = (tokens[k] ?? 0) + Number(v);
    }
  }
  const prompts = calls.map((c) => Number(c.input_tokens ?? 0) + Number(c.cache_read_tokens ?? 0));
  const toolCalls = [];
  for (const c of calls) {
    let list = c.tool_calls;
    if (typeof list === "string") {
      try {
        list = JSON.parse(list.replace(/'/g, '"'));
      } catch {
        list = [...list.matchAll(/'name': '([^']+)'/g)].map((m) => ({ name: m[1], raw: list }));
      }
    }
    for (const t of list ?? []) toolCalls.push({ name: t.name, args: t.args ?? {}, raw: t.raw });
  }
  const results = steps.filter((s) => s.type !== "PLANNER_RESPONSE" && s.type !== "USER_INPUT" && typeof s.content === "string");
  const resultChars = results.map((s) => s.content.length);
  const cutSeen = results.filter((s) => s.content.includes("truncated due to being too long") || /\[Showing lines \d+-\d+ of \d+\. Full output/.test(s.content)).length;
  const commands = toolCalls.filter((t) => t.name === "run_command").map((t) => String(t.args.CommandLine ?? t.raw ?? ""));
  const seen = new Set();
  let reruns = 0;
  for (const cmd of commands) {
    const b = baseCommand(cmd);
    if (seen.has(b)) reruns++;
    seen.add(b);
  }
  const spillReads = toolCalls.filter((t) => JSON.stringify(t.args ?? t.raw ?? "").includes(".system_generated")).length;
  const byName = {};
  for (const t of toolCalls) byName[t.name] = (byName[t.name] ?? 0) + 1;
  return {
    modelCalls: calls.length,
    tokens,
    peakPrompt: Math.max(0, ...prompts),
    lastPrompt: prompts.at(-1) ?? 0,
    toolCalls: toolCalls.length,
    byName,
    commands: commands.length,
    narrowed: commands.filter((c) => NARROW.test(c)).length,
    reruns,
    spillReads,
    resultChars: resultChars.reduce((a, b) => a + b, 0),
    maxResultChars: Math.max(0, ...resultChars),
    cutSeen,
    models: [...new Set(calls.map((c) => c.model).filter(Boolean))],
    toolTrace: toolCalls.map((t) => `${t.name} ${JSON.stringify(t.args).slice(0, 160)}`),
  };
}

// ---------- a long earlier session, for trials that start with a full context ----------


function writeHandover(trial) {
  const r = rngOf(trial.seed ^ 0x5bd1e995);
  const dir = join(ROOT, "handover");
  mkdirSync(dir, { recursive: true });
  const parts = [];
  let size = 0;
  const target = Number(process.env.HANDOVER_CHARS ?? 430_000);
  let n = 0;
  while (size < target) {
    n++;
    const w = r.pick(WORDS);
    const kind = r.int(0, 3);
    let block;
    if (kind === 0) {
      block = `## ${n}. ${w} service notes\n\n${Array.from({ length: r.int(4, 9) }, () => `The ${w} ${r.pick(["worker", "queue", "page", "endpoint", "cron job"])} ${r.pick(["now batches writes", "was moved behind the gateway", "keeps a cursor per tenant", "retries twice with jitter", "reads its limits from the config service"])}; ${r.pick(["see the PR for the numbers", "the dashboard shows the before and after", "this was agreed with the owner", "watch for timeouts on large tenants"])}.`).join(" ")}`;
    } else if (kind === 1) {
      block = `### web/${w}-${n}.tsx\n\n\`\`\`tsx\n${Array.from({ length: r.int(15, 40) }, (_, i) => `${"  ".repeat(r.int(0, 3))}${r.pick(["const", "export function", "return", "if (", "await", "useEffect(() =>"])} ${w}${r.pick(["State", "Rows", "Id", "Props", "Ref"])}${i} ${r.pick(["= useMemo(() => rows.filter(Boolean), [rows]);", "{", "(props.items ?? []).map(toRow);", "&& setOpen(false);", "= await fetchJson(`/api/${w}`);"])}`).join("\n")}\n\`\`\``;
    } else if (kind === 2) {
      block = `### Log excerpt ${n}\n\n${Array.from({ length: r.int(20, 50) }, () => `2026-12-${r.int(20, 31)}T${String(r.int(0, 23)).padStart(2, "0")}:${String(r.int(10, 59))}:${String(r.int(10, 59))}Z ${r.pick(["INFO ", "DEBUG", "WARN "])} ${w}.${r.pick(["sync", "render", "fetch", "cache"])} tenant=${r.hex(6)} ms=${r.int(1, 900)} ${r.pick(["ok", "hit", "miss", "queued", "flushed"])}`).join("\n")}`;
    } else {
      block = `### Decision ${n}: ${w}\n\n- Context: ${Array.from({ length: r.int(12, 30) }, () => r.pick(WORDS)).join(" ")}.\n- Chosen: ${r.pick(["keep it server-side", "move it to the client", "cache it for a minute", "drop it"])}.\n- Left open: ${Array.from({ length: r.int(6, 14) }, () => r.pick(WORDS)).join(" ")}.`;
    }
    parts.push(block);
    size += block.length + 2;
  }
  // agy shows at most 49,152 bytes of one result, so the handover comes in parts that each fit.
  const files = [];
  let chunk = [];
  let chunkSize = 0;
  const flush = () => {
    const file = join(dir, `${trial.id}-part-${String(files.length + 1).padStart(2, "0")}.md`);
    writeFileSync(file, `${chunk.join("\n\n")}\n`);
    files.push(file);
    chunk = [];
    chunkSize = 0;
  };
  for (const part of parts) {
    if (chunkSize + part.length > 44_000) flush();
    chunk.push(part);
    chunkSize += part.length + 2;
  }
  if (chunk.length) flush();
  return files;
}

// agent-default (not a user rule): 2027-01-02 — the benchmark waits while less than this share of the plan's 5-hour
// Gemini limit is left, so that the owner's own Antigravity agents keep theirs.
const KEEP_5H = Number(process.env.KEEP_5H ?? 0.45);
let quotaAt = 0;
let quota;
async function quotaGate() {
  for (;;) {
    if (Date.now() - quotaAt > 120_000) {
      quotaAt = Date.now();
      try {
        const u = JSON.parse(agyUsage());
        const bucket = u.command.data.groups.find((g) => g.name.startsWith("Gemini")).buckets.find((b) => b.window === "5h");
        quota = { left: bucket.remaining_fraction, reset: bucket.reset_time };
        appendFileSync(join(OUT, "quota.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...quota, weekly: u.command.data.groups.find((g) => g.name.startsWith("Gemini")).buckets.find((b) => b.window === "weekly").remaining_fraction })}\n`);
      } catch {
        quota = undefined;
      }
    }
    if (!quota || quota.left >= KEEP_5H) return;
    log(`5-hour limit at ${(quota.left * 100).toFixed(0)}%; waiting until ${quota.reset}`);
    await new Promise((r) => setTimeout(r, 120_000));
  }
}

function agyUsage() {
  try {
    return execFileSync("bash", ["-c", `cd /tmp && SSH_CONNECTION="127.0.0.1 0 127.0.0.1 22" HOME=${homedir()} timeout 30 ${AGY} --no-server usage --json`], { encoding: "utf8", timeout: 40_000 }).slice(0, 2000);
  } catch (e) {
    return `usage failed: ${String(e.message).slice(0, 200)}`;
  }
}

// ---------- one trial ----------

async function runTrial(mcp, trial) {
  const task = TASK[trial.task];
  const dir = join(WORK, trial.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(ROOT, "agylogs"), { recursive: true });
  const started = Date.now();
  const setup = task.setup(dir, trial.seed);
  const state = mcp.add(trial.id, setup.mcp);
  writeFileSync(join(ROOT, "arms", `${trial.id}.json`), JSON.stringify({ arm: trial.arm, phase: trial.ctx === "loaded" ? "warmup" : "task" }));
  const acp = new Acp(dir, trial.id);
  let warmStop;
  let warmSeconds = 0;
  let session;
  let stopReason;
  let error;
  let promptUsage;
  let options = [];
  const t0 = Date.now();
  try {
    const init = await acp.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "cloud-agents", title: "Cloud agents", version: "1" },
    });
    const canAppend = init.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
    const antigravity = { eagerMcpServers: ["cloud"] };
    if (canAppend) antigravity.systemPrompt = { append: trial.arm === "note" ? APPEND + NOTE : APPEND };
    const made = await acp.request("session/new", {
      cwd: dir,
      mcpServers: [{ type: "http", name: "cloud", url: `http://127.0.0.1:${PORT}/mcp/${trial.id}`, headers: [] }],
      _meta: { antigravity },
    });
    session = String(made.sessionId);
    options = flatOptions(made.configOptions);
    const model = options.find((o) => o.id === "model");
    const wanted = process.env.BENCH_MODEL ?? "gemini-4-neon";
    const match = model?.values.find((v) => v.value === wanted || String(v.name).toLowerCase() === wanted);
    if (match && model.current !== match.value) await acp.request("session/set_config_option", { sessionId: session, configId: "model", value: match.value });
    const effort = options.find((o) => o.id === "thought_level");
    const wantedEffort = process.env.BENCH_EFFORT ?? "medium";
    if (effort && effort.current !== wantedEffort && effort.values.some((v) => v.value === wantedEffort)) {
      await acp.request("session/set_config_option", { sessionId: session, configId: "thought_level", value: wantedEffort });
    }
    const deadline = new Promise((_, reject) => setTimeout(() => reject(new Error("trial timed out")), TRIAL_MS));
    if (trial.ctx === "loaded") {
      const handover = writeHandover(trial);
      const warm = await Promise.race([
        acp.request("session/prompt", { sessionId: session, prompt: [{ type: "text", text: `Before your task: the agent that worked on this machine before you left a handover in ${handover.length} parts. Read every part in full, one \`cat\` command per part, in this order:\n${handover.map((f) => `- ${f}`).join("\n")}\nThen reply with one sentence on what the handover covers. Your task follows after that.` }] }),
        deadline,
      ]);
      warmStop = warm.stopReason;
      warmSeconds = (Date.now() - t0) / 1000;
      writeFileSync(join(ROOT, "arms", `${trial.id}.json`), JSON.stringify({ arm: trial.arm, phase: "task" }));
    }
    const answer = await Promise.race([
      acp.request("session/prompt", { sessionId: session, prompt: [{ type: "text", text: setup.prompt }] }),
      deadline,
    ]);
    stopReason = answer.stopReason;
    promptUsage = answer.usage ?? answer._meta?.antigravity?.turnUsage ?? null;
  } catch (e) {
    error = String(e.message ?? e);
    if (session) acp.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: session } });
  }
  const seconds = (Date.now() - t0) / 1000;
  await new Promise((r) => setTimeout(r, 1500));
  acp.stop();
  const taskStart = trial.ctx === "loaded" ? t0 + warmSeconds * 1000 : 0;
  const text = acp.updates
    .filter((u) => u.at >= taskStart && u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text")
    .map((u) => u.content.text)
    .join("");
  const lastUsage = [...acp.updates].reverse().find((u) => u.sessionUpdate === "usage_update");
  const { steps, file } = session ? readSteps(session) : { steps: [] };
  const inputs = steps.map((st, i) => (st.type === "USER_INPUT" ? i : -1)).filter((i) => i >= 0);
  const split = trial.ctx === "loaded" && inputs.length > 1 ? inputs[1] : 0;
  const metrics = metricsOf(steps.slice(split));
  const warmup = split > 0 ? metricsOf(steps.slice(0, split)) : undefined;
  let grade;
  try {
    grade = task.grade(dir, text, setup.expect, { calls: state.calls });
  } catch (e) {
    grade = { correct: false, detail: `grader failed: ${e.message}` };
  }
  const hooks = existsSync(join(ROOT, "hooklog", `${trial.id}.jsonl`))
    ? readFileSync(join(ROOT, "hooklog", `${trial.id}.jsonl`), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  const result = {
    ...trial,
    kind: task.kind,
    where: task.where,
    bytes: task.bytes,
    session,
    stopReason,
    error,
    seconds: seconds - warmSeconds,
    warmSeconds,
    warmStop,
    warmup: warmup && { modelCalls: warmup.modelCalls, tokens: warmup.tokens, lastPrompt: warmup.lastPrompt, resultChars: warmup.resultChars },
    setupSeconds: (t0 - started) / 1000,
    correct: grade.correct,
    recall: grade.recall,
    detail: grade.detail,
    answer: text.slice(-1500),
    promptUsage,
    contextUsed: lastUsage?.used,
    contextSize: lastUsage?.size,
    metrics,
    hooks: hooks.map(({ tool, cut, full, shown, shownBefore, error }) => ({ tool, cut, full, shown, shownBefore, error })),
    mcpCalls: state.mcpCalls,
    slackCalls: state.calls,
    options: options.map((o) => ({ id: o.id, current: o.current })),
    finishedAt: new Date().toISOString(),
  };
  writeFileSync(join(OUT, "results", `${trial.id}.json`), JSON.stringify(result, null, 1));
  if (file && existsSync(file)) writeFileSync(join(OUT, "transcripts", `${trial.id}.jsonl.gz`), gzipSync(readFileSync(file)));
  mcp.remove(trial.id);
  rmSync(dir, { recursive: true, force: true });
  if (session) rmSync(brainDir(session), { recursive: true, force: true });
  rmSync(join(ROOT, "arms", `${trial.id}.json`), { force: true });
  for (const f of existsSync(join(ROOT, "handover")) ? readdirSync(join(ROOT, "handover")) : []) if (f.startsWith(trial.id)) rmSync(join(ROOT, "handover", f), { force: true });
  return result;
}

// ---------- hooks.json ----------

function installHook() {
  const dir = join(homedir(), ".gemini", "config");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "hooks.json");
  const backup = join(ROOT, "hooks.json.before");
  if (existsSync(file) && !existsSync(backup)) {
    const before = readFileSync(file, "utf8");
    if (!before.includes("bench-output")) copyFileSync(file, backup);
  }
  const mine = { "bench-output": { PostToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: `BENCH_ROOT=${ROOT} node ${join(HERE, "hook.mjs")}`, timeout: 20 }] }] } };
  const others = existsSync(backup) ? readJson(backup, {}) : {};
  writeFileSync(file, JSON.stringify({ ...others, ...mine }, null, 2));
}

function removeHook() {
  const file = join(homedir(), ".gemini", "config", "hooks.json");
  const backup = join(ROOT, "hooks.json.before");
  if (existsSync(backup)) copyFileSync(backup, file);
  else rmSync(file, { force: true });
}

// ---------- progress to a gist ----------

let lastUpload = 0;
function upload(force = false) {
  if (!GIST || (!force && Date.now() - lastUpload < 120_000)) return;
  lastUpload = Date.now();
  try {
    const rows = readdirSync(join(OUT, "results")).map((f) => {
      const r = readJson(join(OUT, "results", f), null);
      if (!r) return null;
      const { answer, metrics, mcpCalls, slackCalls, hooks, ...rest } = r;
      return JSON.stringify({ ...rest, answerTail: String(answer).slice(-300), metrics: { ...metrics, toolTrace: metrics.toolTrace.slice(0, 40) }, hooks, mcpCalls: mcpCalls?.length, slackCalls });
    });
    const payload = { files: { "summary.jsonl": { content: `${rows.filter(Boolean).join("\n")}\n` }, "progress.txt": { content: status() } } };
    writeFileSync(join(ROOT, "gist.json"), JSON.stringify(payload));
    execFileSync("gh", ["api", "-X", "PATCH", `gists/${GIST}`, "--input", join(ROOT, "gist.json")], { stdio: "ignore", timeout: 60_000 });
  } catch (e) {
    log(`gist upload failed: ${String(e.message).slice(0, 200)}`);
  }
}

function status() {
  const schedule = readJson(join(OUT, "schedule.json"), []);
  const done = new Set(readdirSync(join(OUT, "results")).map((f) => f.replace(".json", "")));
  const byArm = {};
  for (const f of done) {
    const r = readJson(join(OUT, "results", `${f}.json`), null);
    if (!r) continue;
    const a = (byArm[`${r.arm} ${r.ctx ?? "fresh"}`] ??= { n: 0, ok: 0, err: 0 });
    a.n++;
    a.ok += r.correct ? 1 : 0;
    a.err += r.error ? 1 : 0;
  }
  return `${new Date().toISOString()} done ${done.size} of ${schedule.length}\n${Object.entries(byArm).map(([k, v]) => `${k}: ${v.ok}/${v.n} correct, ${v.err} errors`).join("\n")}\n`;
}

// ---------- main ----------

async function runAll(workers, only) {
  const schedule = readJson(join(OUT, "schedule.json"), []);
  const done = new Set(readdirSync(join(OUT, "results")).map((f) => f.replace(".json", "")));
  const queue = schedule.filter((t) => !done.has(t.id) && (!only || only.includes(t.id) || only.includes(t.task)));
  log(`usage before: ${agyUsage().replace(/\s+/g, " ")}`);
  log(`running ${queue.length} trials with ${workers} workers (${done.size} done before); agy ${execFileSync(AGY, ["--version"], { encoding: "utf8" }).trim()}`);
  installHook();
  const mcp = startMcp(PORT);
  rmSync(join(OUT, "DONE"), { force: true });
  writeFileSync(join(OUT, "running"), String(process.pid));
  let failedInARow = 0;
  const worker = async (w) => {
    while (queue.length) {
      await quotaGate();
      if (!queue.length) break;
      const trial = queue.shift();
      log(`w${w} start ${trial.id} ${trial.task} ${trial.arm} rep${trial.rep}`);
      try {
        const r = await runTrial(mcp, trial);
        failedInARow = r.error && !r.metrics.modelCalls ? failedInARow + 1 : 0;
        log(`w${w} done  ${trial.id} ${trial.task} ${trial.arm} ${trial.ctx ?? "fresh"} correct=${r.correct} ${r.seconds.toFixed(0)}s calls=${r.metrics.modelCalls} in=${r.metrics.tokens.input_tokens ?? 0} cached=${r.metrics.tokens.cache_read_tokens ?? 0} ${r.error ?? ""} ${r.detail.slice(0, 80)}`);
      } catch (e) {
        failedInARow++;
        log(`w${w} CRASH ${trial.id} ${e.stack?.slice(0, 400)}`);
      }
      // agent-default (not a user rule): 2027-01-02 — ten trials in a row without a model call means agy can't run here.
      if (failedInARow >= 10) {
        log("10 trials in a row got no model call; stopping");
        queue.length = 0;
      }
      upload();
    }
  };
  await Promise.all(Array.from({ length: workers }, (_, w) => worker(w)));
  mcp.close();
  removeHook();
  rmSync(join(OUT, "running"), { force: true });
  log(`usage after: ${agyUsage().replace(/\s+/g, " ")}`);
  writeFileSync(join(OUT, "DONE"), status());
  upload(true);
  log("DONE");
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "plan") {
  const reps = Number(rest[0] ?? 1);
  const tasks = rest[1] ? rest[1].split(",") : TASKS.map((t) => t.id);
  const arms = rest[2] ? rest[2].split(",") : ARMS;
  const contexts = rest[3] ? rest[3].split(",") : ["fresh"];
  plan(reps, tasks, arms, contexts);
} else if (cmd === "run") {
  const w = rest.indexOf("--workers");
  const o = rest.indexOf("--only");
  await runAll(w >= 0 ? Number(rest[w + 1]) : 4, o >= 0 ? rest[o + 1].split(",") : undefined);
  process.exit(0);
} else if (cmd === "status") {
  process.stdout.write(status());
} else {
  process.stdout.write("usage: node harness.mjs plan <reps> [tasks] [arms] | run [--workers N] [--only ids] | status\n");
}
