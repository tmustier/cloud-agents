// cluster.mjs <pg|vg> <rounds> [servers]: several servers of one setup; one is killed at random moments, its disk
// deleted and a new one started, while agents are started through whichever is up. Whatever was confirmed must be there.
import { up, rest } from "./lib.mjs"; import { rmSync } from "node:fs";
process.setMaxListeners(0);
const [kind, rounds, n = "3"] = process.argv.slice(2); const ns = "c" + Date.now(); const base = 9600 + Math.floor(Math.random() * 200);
const dir = (i) => `/tmp/${ns}-${i}-${Math.random()}`;
const logs = []; const watch = (x) => { const s = x.s; logs.push(() => s.log); void s.gone.then((code) => { if (x.s === s) { console.error(`SERVER ${x.i} ENDED BY ITSELF with ${code}\n${s.log.split("\n").slice(-25).join("\n").slice(-3000)}`); for (const y of servers) if (y.s && y !== x) console.error(`--- meanwhile on ${y.i}:\n${y.s.log.split("\n").filter((l) => /Taking over|sign of life|no longer list|gone|could not/i.test(l)).slice(-8).join("\n").slice(-1500)}`); } }); };
const servers = []; for (let i = 0; i < +n; i++) { const d = dir(i); const x = { i, d, s: await up(kind, base + i, ns, d) }; watch(x); servers.push(x); }
const any = () => { const a = servers.filter((x) => x.s); return a[Math.floor(Math.random() * a.length)].s; };
const within = (work, ms = 15000) => Promise.race([work, rest(ms).then(() => { throw new Error("no answer") })]);
let on = true, count = 0, refused = 0; const acked = [], backs = [], froze = [], thawed = [];
const task = () => `number ${count++}\n/tool_search {"query":"schedule 1"}\n/tool_search {"query":"schedule 2"}`;
const w = async () => { while (on) { try { const a = await within(any().api("POST", "/agents", { task: task() })); a.id ? acked.push(a.id) : refused++; } catch { refused++; } await rest(60 + Math.random() * 120); } };
const ws = [w(), w(), w()];
for (let r = 0; r < +rounds; r++) {
  await rest(300 + Math.random() * 1200);
  const x = servers[Math.floor(Math.random() * servers.length)]; const old = x.s; const probe = acked.at(-1);
  const freezes = process.env.FREEZE && r % 2 === 0;
  x.s = undefined; if (freezes) old.c.kill("SIGSTOP"); else { old.c.kill("SIGKILL"); await old.gone; rmSync(x.d, { recursive: true, force: true }); }
  const t = Date.now(); console.error(`round ${r}: killed ${x.i}, confirmed ${acked.length}`);
  if (probe) { for (;;) { if (Date.now() - t > 30000) { console.error(`STUCK probe ${probe} after killing ${x.i}`); for (const y of servers) if (y.s) { try { console.error(y.i, JSON.stringify(await within(y.s.api("GET", `/agents/${probe}/transcript`), 5000)).slice(0, 200)); } catch (e) { console.error(y.i, String(e)); } console.error(y.s.log.split("\n").slice(-12).join("\n").slice(-1500)); } process.exit(3); } try { if (Array.isArray(await within(any().api("GET", `/agents/${probe}/transcript`), 5000))) break; } catch {} await rest(20); } backs.push(Date.now() - t); }
  if (freezes) { froze.push(backs.at(-1)); await rest(6500); old.c.kill("SIGCONT"); const ended = await Promise.race([old.gone, rest(8000).then(() => "still running")]); thawed.push(ended); old.c.kill("SIGKILL"); await old.gone; rmSync(x.d, { recursive: true, force: true }); }
  x.d = dir(x.i); console.error(`round ${r}: back after ${Date.now() - t}, starting ${x.i}`); x.s = await up(kind, base + x.i, ns, x.d); watch(x);
}
console.error("kills done");
on = false; await Promise.all(ws);
const look = async () => { let missing = 0, open = 0, limit = 0, wrong = 0; const l = await any().api("GET", "/agents?all=1");
  for (const id of acked) { const r = await within(any().api("GET", `/agents/${id}/transcript`), 30000).catch((e) => { console.error(`STUCK look ${id} ${e}`); if (!globalThis.told) { globalThis.told = true; for (const y of servers) console.error(`--- server ${y.i}\n${y.s.log.split("\n").slice(-15).join("\n").slice(-2500)}`); } return undefined; }); if (!Array.isArray(r)) { missing++; continue; } const c = (x) => r.filter((e) => e.role === x).length;
    if (r.at(-1)?.role !== "assistant") { (Array.isArray(l) && l.find((a) => a.id === id)?.status === "failed") ? limit++ : open++; } else if (c("user") !== 1 || c("tool call") !== c("tool result") + c("tool error")) wrong++; }
  return { missing, open, limit, wrong }; };
// Nobody asks for them meanwhile: those that were cut off have to be woken by the lists the servers took over.
await rest(+(process.env.QUIET_MS ?? 25000)); const first = await look(); let last = first; const t = Date.now();
while (last.open && Date.now() - t < 40000) { await rest(500); last = await look(); }
if (process.env.WHY) { const l = await any().api("GET", "/agents?all=1"); for (const a of l.filter((a) => a.status === "failed" && acked.includes(a.id)).slice(0, 3)) { const r = await any().api("GET", `/agents/${a.id}/transcript`); console.log(JSON.stringify({ row: a, detail: await any().api("GET", `/agents/${a.id}`).catch(String), logs: logs.flatMap((l, i) => l().split("\n").filter((x) => x.includes(a.id)).map((x) => `${i}: ${x.slice(0, 600)}`)).slice(0, 12), last: r.slice(-3).map((e) => `${e.role}: ${String(e.text ?? e.error ?? "").slice(0, 160)}`) })); }
  console.log(logs.flatMap((l) => l().split("\n").filter((x) => /^slow |Taking over/.test(x))).slice(-40).join("\n"));
  console.log(servers.map((x) => (x.s.log.match(/taken over[^\n]*/g) ?? []).length + " taken over; " + (x.s.log.match(/could not be woken[^\n]*/g) ?? []).slice(0, 2).join(" | ")).join("\n")); }
backs.sort((a, b) => a - b);
console.log(JSON.stringify({ kind, servers: +n, kills: +rounds, confirmed: acked.length, refusedWhileKilling: refused, missing: last.missing, unfinishedAtFirstLook: first.open, neverFinished: last.open, hitRestartLimit: last.limit, wrong: last.wrong, ...(process.env.FREEZE && { answersAgainAfterFreezeMs: froze, frozenOnesEndedWith: thawed }), medianAnswersAgainMs: backs[backs.length >> 1], slowestAnswersAgainMs: backs.at(-1) }));
process.exit();
