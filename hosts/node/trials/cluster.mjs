// cluster.mjs <pg|vg> <rounds> [servers]: several servers of one setup; one is killed at random moments, its disk
// deleted and a new one started, while agents are started through whichever is up. Whatever was confirmed must be there.
import { up, rest } from "./lib.mjs"; import { rmSync } from "node:fs";
process.setMaxListeners(0);
const [kind, rounds, n = "3"] = process.argv.slice(2); const ns = "c" + Date.now(); const base = 9600 + Math.floor(Math.random() * 200);
const dir = (i) => `/tmp/${ns}-${i}-${Math.random()}`;
const servers = []; for (let i = 0; i < +n; i++) { const d = dir(i); servers.push({ i, d, s: await up(kind, base + i, ns, d) }); }
const any = () => { const a = servers.filter((x) => x.s); return a[Math.floor(Math.random() * a.length)].s; };
const within = (work, ms = 15000) => Promise.race([work, rest(ms).then(() => { throw new Error("no answer") })]);
let on = true, count = 0, refused = 0; const acked = [], backs = [];
const task = () => `number ${count++}\n/tool_search {"query":"schedule 1"}\n/tool_search {"query":"schedule 2"}`;
const w = async () => { while (on) { try { const a = await within(any().api("POST", "/agents", { task: task() })); a.id ? acked.push(a.id) : refused++; } catch { refused++; } await rest(60 + Math.random() * 120); } };
const ws = [w(), w(), w()];
for (let r = 0; r < +rounds; r++) {
  await rest(300 + Math.random() * 1200);
  const x = servers[Math.floor(Math.random() * servers.length)]; const old = x.s; const probe = acked.at(-1);
  x.s = undefined; old.c.kill("SIGKILL"); await old.gone; rmSync(x.d, { recursive: true, force: true });
  const t = Date.now();
  if (probe) { for (;;) { try { if (Array.isArray(await within(any().api("GET", `/agents/${probe}/transcript`), 5000))) break; } catch {} await rest(20); } backs.push(Date.now() - t); }
  x.d = dir(x.i); x.s = await up(kind, base + x.i, ns, x.d);
}
on = false; await Promise.all(ws);
const look = async () => { let missing = 0, open = 0, limit = 0, wrong = 0; const l = await any().api("GET", "/agents?all=1");
  for (const id of acked) { const r = await any().api("GET", `/agents/${id}/transcript`); if (!Array.isArray(r)) { missing++; continue; } const c = (x) => r.filter((e) => e.role === x).length;
    if (r.at(-1)?.role !== "assistant") { (Array.isArray(l) && l.find((a) => a.id === id)?.status === "failed") ? limit++ : open++; } else if (c("user") !== 1 || c("tool call") !== c("tool result") + c("tool error")) wrong++; }
  return { missing, open, limit, wrong }; };
// Nobody asks for them meanwhile: those that were cut off have to be woken by the lists the servers took over.
await rest(+(process.env.QUIET_MS ?? 25000)); const first = await look(); let last = first; const t = Date.now();
while (last.open && Date.now() - t < 40000) { await rest(500); last = await look(); }
backs.sort((a, b) => a - b);
console.log(JSON.stringify({ kind, servers: +n, kills: +rounds, confirmed: acked.length, refusedWhileKilling: refused, missing: last.missing, unfinishedAtFirstLook: first.open, neverFinished: last.open, hitRestartLimit: last.limit, wrong: last.wrong, medianAnswersAgainMs: backs[backs.length >> 1], slowestAnswersAgainMs: backs.at(-1) }));
process.exit();
