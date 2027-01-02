// calls.mjs: what a call between two servers costs by itself, without any object's work
import { spawn } from "node:child_process"; import { setTimeout as rest } from "node:timers/promises";
const { callAt, keyOf } = await import("../calls.ts");
const ns = "cb" + Date.now(), port = 9700 + Math.floor(Math.random() * 90), state = "postgres://postgres:local@127.0.0.1/postgres";
const c = spawn("bash", ["/workspace/.wrangler/tools/host.sh", "pg", port, `/tmp/${ns}`], { env: { ...process.env, NS: ns }, stdio: "ignore" }); process.on("exit", () => c.kill("SIGKILL"));
for (;;) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).status === 401) break; } catch {} await rest(50); }
const peer = { id: "x", address: `http://127.0.0.1:${port}` }, key = keyOf(state, "locallocal", `${ns}/`);
const call = (args) => callAt(peer, key, { kind: "", id: "", method: "\0echo", args });
const small = [{ agentId: "a".repeat(36), text: "hello", at: Date.now() }], large = [{ text: "x".repeat(100_000) }];
for (const [label, args] of [["a small call", small], ["a call with 100 KB", large]]) {
  for (let i = 0; i < 300; i++) await call(args);
  let t = performance.now(); for (let i = 0; i < 2000; i++) await call(args); const one = (performance.now() - t) / 2000;
  t = performance.now(); for (let i = 0; i < 40; i++) await Promise.all(Array.from({ length: 50 }, () => call(args))); const many = (performance.now() - t) / 2000;
  console.log(`${label}: ${(one * 1000).toFixed(0)} µs one after another, ${(many * 1000).toFixed(0)} µs each when 50 go at once`);
}
process.exit();
