// speed.mjs <port>: forty agents one after another, each with five tool calls, until each has answered.
// BASE=<address> asks there instead; BASES=<name> asks every server that name resolves to, picked at random for each request.
import { resolve6 } from "node:dns/promises";
const port = process.argv[2];
const bases = process.env.BASES ? (await resolve6(process.env.BASES)).map((ip) => `http://[${ip}]:${port}`) : [process.env.BASE ?? `http://127.0.0.1:${port}`];
const api = async (m, p, b) => {
  const r = await fetch(`${bases[Math.floor(Math.random() * bases.length)]}${p}`, { method: m, headers: { authorization: "Bearer offline", "content-type": "application/json" }, ...(b && { body: JSON.stringify(b) }) });
  return r.json();
};
const task = "go\n" + [1, 2, 3, 4, 5].map((i) => `/tool_search {"query":"schedule ${i}"}`).join("\n");
const ms = []; let polls = 0;
const count = Number(process.env.COUNT ?? 40);
for (let i = 0; i < count; i++) {
  const t = performance.now(); const a = await api("POST", "/agents", { task }); let asked = 0;
  for (;;) { asked++; const r = await api("GET", `/agents/${a.id}/transcript`); if (Array.isArray(r) && r.at(-1)?.role === "assistant") break; await new Promise((r) => setTimeout(r, 8)); }
  polls += asked; ms.push(performance.now() - t);
}
ms.sort((a, b) => a - b);
console.log(`${bases.length} server(s): five tool calls: median ${ms[count >> 1].toFixed(0)} ms, slowest of ${count} ${ms.at(-1).toFixed(0)} ms, asked ${Math.round(polls / count)} times each`);
