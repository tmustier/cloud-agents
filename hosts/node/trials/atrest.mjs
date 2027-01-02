// atrest.mjs <pg|vg> <agents> [servers]: many agents run and go to rest; what the servers hold must not grow with them
import { spawn, execSync } from "node:child_process"; import { setTimeout as rest } from "node:timers/promises";
const [kind, total, n = "3"] = process.argv.slice(2); const ns = "r" + Date.now(), port = 9400 + Math.floor(Math.random() * 90);
const c = spawn("bash", ["/workspace/.wrangler/tools/many.sh", kind, port, `/tmp/${ns}`, n], { env: { ...process.env, NS: ns, HOST_REST_MS: "1000", HOST_STATS: "5000" }, stdio: ["pipe", "pipe", "pipe"] });
let log = ""; for (const o of [c.stdout, c.stderr]) o.on("data", (d) => (log += d)); process.on("exit", () => c.kill("SIGKILL"));
const api = async (m, p, b) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: m, headers: { authorization: "Bearer offline", "content-type": "application/json", connection: "close" }, ...(b && { body: JSON.stringify(b) }) }); const x = await r.text(); try { return JSON.parse(x); } catch { return x; } };
for (;;) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).status === 401) break; } catch {} await rest(50); }
await api("PUT", "/credentials/anthropic", { type: "api_key", key: "offline" });
const own = () => execSync(`for p in $(pgrep -f "start.ts.*/tmp/${ns}/"); do awk '/^[0-9a-f]+-[0-9a-f]+ /{n=$6; if(n!="")sub(/.*\\//,"",n)} /^Private_(Clean|Dirty):/{p[n]+=$2;t+=$2} END{printf "%d ",(t-p["node"])/1024}' /proc/$p/smaps; done`).toString().trim().split(" ").map(Number);
const live = () => (log.match(/stats live=(\d+)/g) ?? []).slice(-Number(n)).map((x) => Number(x.split("=")[1])).reduce((a, b) => a + b, 0);
const ids = []; let failed = 0; const t0 = Date.now(); const marks = [];
const mark = async (label) => { marks.push({ label, agents: ids.length, live: live(), ownMB: own() }); console.log(JSON.stringify(marks.at(-1))); };
await mark("before");
const one = async () => { while (ids.length + failed < +total) { try { const a = await api("POST", "/agents", { task: "hi" }); a.id ? ids.push(a.id) : failed++; } catch { failed++; } } };
const workers = Array.from({ length: 12 }, one); const steps = [0.1, 0.25, 0.5, 0.75].map((f) => Math.floor(f * +total));
const watch = (async () => { for (const at of steps) { while (ids.length < at) await rest(200); await mark(`${at} started`); } })();
await Promise.all(workers); await watch; const started = Date.now() - t0;
await rest(20000); await mark("all started, 20 s later"); await rest(70000); await mark("90 s later");
const ms = []; for (let i = 0; i < 100; i++) { const id = ids[Math.floor(Math.random() * ids.length)]; const t = performance.now(); const r = await api("GET", `/agents/${id}/transcript`); if (Array.isArray(r) && r.length) ms.push(performance.now() - t); }
ms.sort((a, b) => a - b);
console.log(JSON.stringify({ kind, servers: +n, agents: ids.length, failed, startedPerSecond: Math.round(ids.length / (started / 1000)), woken: ms.length, medianWakeMs: Math.round(ms[ms.length >> 1]), slowestWakeMs: Math.round(ms.at(-1)) }));
process.exit();
