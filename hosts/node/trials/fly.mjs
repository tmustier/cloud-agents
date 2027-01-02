// fly.mjs <app> <rounds>: the kill trial on real machines at Fly.io. Agents are started through the app's public
// address all the while; each round one machine is killed (its root disk goes with it) and started again.
import { spawnSync } from "node:child_process"; import { setTimeout as rest } from "node:timers/promises";
const [app, rounds = "10"] = process.argv.slice(2); const base = `https://${app}.fly.dev`;
const fly = (...args) => spawnSync("fly", [...args, "-a", app], { encoding: "utf8" }).stdout;
const machines = () => JSON.parse(fly("machine", "list", "--json")).map(({ id, state }) => ({ id, state }));
const within = (work, ms = 15000) => Promise.race([work, rest(ms).then(() => { throw new Error("no answer"); })]);
const api = async (m, p, b) => { const r = await fetch(`${base}${p}`, { method: m, headers: { authorization: "Bearer offline", "content-type": "application/json" }, ...(b && { body: JSON.stringify(b) }) }); const x = await r.text(); try { return JSON.parse(x); } catch { return x; } };
await api("PUT", "/credentials/anthropic", { type: "api_key", key: "offline" });
let on = true, count = 0, refused = 0; const acked = [], backs = [];
const task = () => `number ${count++}\n/tool_search {"query":"schedule 1"}\n/tool_search {"query":"schedule 2"}`;
const w = async () => { while (on) { try { const a = await within(api("POST", "/agents", { task: task() })); a.id ? acked.push(a.id) : refused++; } catch { refused++; } await rest(150 + Math.random() * 250); } };
const ws = [w(), w(), w()]; const all = machines(); console.error(`${all.length} machines`);
for (let r = 0; r < +rounds; r++) {
  await rest(2000 + Math.random() * 4000);
  const { id } = all[Math.floor(Math.random() * all.length)]; const probe = acked.at(-1);
  fly("machine", "kill", id); const t = Date.now();
  for (;;) { try { if (Array.isArray(await within(api("GET", `/agents/${probe}/transcript`), 8000))) break; } catch {} await rest(50); }
  backs.push(Date.now() - t); console.error(`round ${r}: killed ${id}, confirmed ${acked.length}, answers again after ${backs.at(-1)} ms`);
  while (machines().find((m) => m.id === id)?.state !== "stopped") await rest(500);
  fly("machine", "start", id); await rest(12000);
}
on = false; await Promise.all(ws);
const look = async () => { let missing = 0, open = 0, failed = 0, wrong = 0; const l = await api("GET", "/agents?all=1");
  for (const id of acked) { const r = await within(api("GET", `/agents/${id}/transcript`), 30000).catch(() => undefined); if (!Array.isArray(r)) { missing++; continue; } const c = (x) => r.filter((e) => e.role === x).length;
    if (r.at(-1)?.role !== "assistant") { (Array.isArray(l) && l.find((a) => a.id === id)?.status === "failed") ? failed++ : open++; } else if (c("user") !== 1 || c("tool call") !== c("tool result") + c("tool error")) wrong++; }
  return { missing, open, failed, wrong }; };
await rest(25000); const first = await look(); let last = first; const t = Date.now();
while ((last.open || last.missing) && Date.now() - t < 60000) { await rest(2000); last = await look(); }
backs.sort((a, b) => a - b);
console.log(JSON.stringify({ app, machines: all.length, kills: +rounds, confirmed: acked.length, refusedWhileKilling: refused, missing: last.missing, unfinishedAtFirstLook: first.open, neverFinished: last.open, failed: last.failed, wrong: last.wrong, medianAnswersAgainMs: backs[backs.length >> 1], slowestAnswersAgainMs: backs.at(-1) }));
process.exit();
