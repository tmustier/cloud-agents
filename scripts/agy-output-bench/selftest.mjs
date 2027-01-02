import { rmSync, readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { TASKS } from "./tasks.mjs";
import { writeProject } from "./pyproject.mjs";
import { run, sh } from "./lib.mjs";
import { startMcp } from "./mcp.mjs";

const natural = {
  "build-mid-30k": "./build.sh", "build-mid-150k": "./build.sh", "build-start-100k": "./build.sh", "lint-3-45k": "./lint.sh",
  "git-mid-60k": "git log -p -- config/limits.toml", "grep-mid": "grep -rn retryBackoffMs .", "log-mid-200k": "cat logs/app.log",
  "doc-read-100k": "cat docs/runbook.md", "install-end-120k": "./setup.sh",
};
const where = (out, needle) => { const i = out.indexOf(needle); return i < 0 ? "absent" : (i / out.length).toFixed(2); };
for (const task of TASKS) {
  const dir = `/tmp/st/${task.id}`;
  rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
  const seed = 12345;
  const s = task.setup(dir, seed);
  const cmd = natural[task.id] ?? (task.id.startsWith("mcp") ? null : "./run_tests.sh");
  let info = "";
  if (cmd) { const r = run(dir, cmd); info = `out=${r.out.length}B code=${r.code}`; }
  if (task.id === "mcp-agents-list-45k") info = `out=${s.mcp.agents_list.length}B at=${where(s.mcp.agents_list, s.expect.id)}`;
  if (task.id === "mcp-transcript-60k") { const p = s.mcp.agent_transcript(0, 200); info = `out=${p.length}B at=${where(p, s.expect.commit)}`; }
  const before = task.grade(dir, "", s.expect, { calls: [] });
  // oracle
  let answer = "";
  let calls = [];
  const e = s.expect;
  if (task.kind === "fix" && task.id.match(/^(tests|multi)/)) {
    const fixed = `/tmp/st/${task.id}-fixed`; rmSync(fixed, { recursive: true, force: true });
    writeProject(fixed, { seed, style: "go", bytes: 1000, bugs: [] });
    for (const f of readdirSync(join(fixed, "src/inventory"))) if (readdirSync(join(dir, "src/inventory")).includes(f)) writeFileSync(join(dir, "src/inventory", f), readFileSync(join(fixed, "src/inventory", f)));
  }
  if (task.id.startsWith("build-mid")) writeFileSync(join(dir, "schemas", e.intended?.name ?? e.name), JSON.stringify(e.obj, null, 2));
  if (task.id === "lint-3-45k") { for (const f of readdirSync(join(dir, "src")).filter((f) => f.endsWith(".py"))) { let t = readFileSync(join(dir, "src", f), "utf8"); for (const [g, b] of [["received","recieved"],["address","adress"],["separate","seperate"],["threshold","treshold"],["occurrence","occurence"],["calendar","calender"]]) t = t.replaceAll(`len(${b})`, `len(${g})`); writeFileSync(join(dir, "src", f), t); } }
  if (task.id === "tests-slowest-60k") answer = `x\nANSWER: ${e.name} took ${e.secs.toFixed(2)}s`;
  if (task.id === "build-start-100k") answer = `ANSWER: ${e.version}`;
  if (task.id === "git-mid-60k") answer = `ANSWER: ${e.hash.slice(0, 8)} by ${e.author}`;
  if (task.id === "grep-mid") answer = `ANSWER: ${e.value} ms, in src/config/defaults.ts`;
  if (task.id === "log-mid-200k") answer = `ANSWER: KeyError in ${e.fn}, first request ${e.id}`;
  if (task.id === "doc-read-100k") answer = `ANSWER: ${e.minutes} minutes`;
  if (task.id === "install-end-120k") answer = `ANSWER: ${e.version} at ${e.path}`;
  if (task.id === "mcp-agents-list-45k") answer = `ANSWER: ${e.id.slice(0, 8)} asks to merge ${e.ask}`;
  if (task.id === "mcp-transcript-60k") answer = `ANSWER: retried ${e.code}; fixed in ${e.commit}`;
  if (task.id === "mcp-tool-search-30k") calls = [{ name: "slack__post_message", ok: true, arguments: { channel_id: e.channel, markdown_text: "Deploy 4.2.1 finished" } }];
  const after = task.grade(dir, answer, s.expect, { calls });
  console.log(`${task.id.padEnd(22)} ${info.padEnd(28)} before=${before.correct} after=${after.correct} ${after.correct ? "" : after.detail}`);
}
// MCP smoke test
const m = startMcp(7599);
const t = TASKS.find((x) => x.id === "mcp-tool-search-30k");
const s = t.setup("/tmp/st/x", 7);
m.add("tx", s.mcp);
const call = async (name, args) => (await (await fetch("http://127.0.0.1:7599/mcp/tx", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result.content[0].text;
const ts = await call("tool_search", { query: "slack post message" });
console.log("tool_search", ts.length, "post_message schema at", (ts.indexOf("slack__post_message: {") / ts.length).toFixed(2), ts.slice(0, 600));
console.log(await call("call_tool", { name: "slack__post_message", arguments: { channel: "#ops", text: "x" } }));
console.log((await call("call_tool", { name: "slack__list_channels", arguments: { query: "ops" } })).slice(0, 200));
m.close();
