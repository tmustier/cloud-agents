import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  arr,
  bool,
  compile,
  int,
  nullable,
  num,
  obj,
  oneOf,
  opt,
  str,
} from "@earendil-works/pi-schema";
import type { Static } from "@earendil-works/pi-schema";

const arms = ["cloudflare", "e2b", "sailbox"] as const;
const provider = oneOf(arms);
const duration = num({ minimum: 0 });
const row = { agentId: str() };
const sample = { ...row, at: int() };
const report = obj(
  {
    from: int(),
    to: int(),
    notCopied: opt(arr(str())),
    agents: arr(
      obj(
        { ...row, arm: provider, provider, activeMs: duration, switchedAt: opt(int()) },
        { open: true },
      ),
    ),
    events: arr(
      obj(
        {
          ...sample,
          provider: str(),
          event: str(),
          first: opt(bool()),
          totalMs: opt(duration),
          from: opt(str()),
          stage: opt(str()),
        },
        { open: true },
      ),
    ),
    meters: arr(
      obj(
        { ...row, provider: str(), cost: nullable(num()), complete: bool(), problem: opt(str()) },
        { open: true },
      ),
    ),
    tests: arr(obj({ ...sample, command: str(), ms: duration, failed: bool() }, { open: true })),
  },
  { open: true },
);
type Report = Static<typeof report>;

function times(samples: Array<number | undefined>) {
  const ms = samples.filter((x) => x !== undefined).sort((a, b) => a - b);
  const percentile = (p: number) => ((ms[Math.ceil(ms.length * p) - 1] ?? 0) / 1000).toFixed(3);
  return (
    `n=${ms.length}` +
    (ms.length ? ` p50=${percentile(0.5)}s p90=${percentile(0.9)}s` : "") +
    (ms.length < samples.length ? ` untimed=${samples.length - ms.length}` : "")
  );
}

const key = (r: { provider: string; agentId: string }) => `${r.provider}/${r.agentId}`;

function summarize(data: Report, arm: (typeof arms)[number]) {
  const agents = data.agents.filter((a) => a.arm === arm);
  const ids = new Set(agents.map((a) => a.agentId));
  const assigned = (r: { agentId: string }) => ids.has(r.agentId);
  const events = data.events.filter(assigned);
  const tests = data.tests.filter(assigned);
  const meters = data.meters.filter(assigned);
  const switched = agents.filter((a) => a.switchedAt !== undefined || a.provider !== arm).length;
  const hours = agents.reduce((sum, a) => sum + a.activeMs, 0) / 3_600_000;
  const lines = [
    `\n${arm}: ${agents.length} randomized, ${switched} switched, ${hours.toFixed(4)} active agent-hours`,
  ];
  if (!agents.length) {
    return lines;
  }
  const stale = data.notCopied?.filter((id) => ids.has(id)).length ?? 0;
  if (stale) {
    lines.push(
      `WARNING: ${stale} agents without a fresh transcript; hours and observations may be incomplete`,
    );
  }
  const missing = new Set(
    events
      .filter((e) =>
        ["starting", "started", "ready", "usage", "stopped", "failed"].includes(e.event),
      )
      .map(key),
  );
  let cost = 0;
  const problems = [];
  for (const meter of meters) {
    missing.delete(key(meter));
    cost += meter.cost ?? 0;
    if (!meter.complete || meter.cost === null) {
      problems.push(`${meter.provider}: ${meter.problem ?? "incomplete meter"}`);
    }
  }
  for (const pair of missing) {
    problems.push(`${pair.split("/")[0]}: missing meter`);
  }
  const partial = !!(stale || problems.length || !meters.length);
  const rate = hours && !partial ? `$${(cost / hours).toFixed(4)}` : "unavailable";
  const money = meters.some((m) => m.cost !== null) ? `$${cost.toFixed(5)}` : "unavailable";
  lines.push(
    `Sandbox cost: ${money}${partial ? " (partial data)" : ""}; per active agent-hour: ${rate}`,
  );
  for (const [problem, rows] of Map.groupBy(problems, (p) => p)) {
    lines.push(`  ${problem} (${rows.length})`);
  }
  const attempts = events.filter((e) => e.event === "starting");
  const ready = events.filter((e) => e.event === "ready");
  const starts = events.filter((e) => e.event === "started");
  const failed = events.filter((e) => e.event === "failed");
  const fallback = events.filter((e) => e.event === "fallback");
  lines.push(
    `attempts=${attempts.length}, starts=${starts.length}, ready=${ready.length}, failures=${failed.length} (agents=${new Set(failed.map((e) => e.agentId)).size}), fallbacks=${fallback.length}`,
  );
  for (const [stage, rows] of Map.groupBy(failed, (e) => `${e.provider}/${e.stage ?? "unknown"}`)) {
    lines.push(`  failed ${stage}: ${rows.length}`);
  }
  for (const [kind, rows] of Map.groupBy(starts, (e) =>
    e.from === "memory"
      ? "memory wake"
      : e.first
        ? "first start"
        : e.first === false
          ? "other restart"
          : "unclassified",
  )) {
    lines.push(`  ${kind}: ${times(rows.map((e) => e.totalMs))}`);
  }
  if (ready.length) {
    lines.push(`  ready including setup: ${times(ready.map((e) => e.totalMs))}`);
  }
  for (const [command, rows] of Map.groupBy(tests, (t) => t.command)) {
    const passed = rows.filter((t) => !t.failed);
    lines.push(
      `  ${command}: ${times(passed.map((t) => t.ms))}, failed=${rows.length - passed.length}`,
    );
  }
  if (!tests.length) {
    lines.push("  No recorded test runs");
  }
  return lines;
}

export function formatTrial(value: unknown) {
  const schema = compile(report);
  if (!schema.check(value)) {
    throw new Error(`Invalid trial report: ${JSON.stringify(schema.errors(value)[0])}`);
  }
  return [
    `Sandbox trial by original assignment: ${new Date(value.from).toISOString()} to ${new Date(value.to).toISOString()}`,
    ...arms.flatMap((arm) => summarize(value, arm)),
  ].join("\n");
}

function config() {
  const { CLOUD_AGENTS_URL: url, CLOUD_AGENTS_TOKEN: token } = process.env;
  if (url && token) {
    return { url, token };
  }
  if (url !== undefined || token !== undefined) {
    throw new Error(
      "Set both CLOUD_AGENTS_URL and CLOUD_AGENTS_TOKEN, or unset both to use the saved config",
    );
  }
  const file = join(homedir(), ".config", "cloud-agents", "config.json");
  const saved: unknown = JSON.parse(readFileSync(file, "utf8"));
  const schema = compile(obj({ url: str(), token: str() }, { open: true }));
  if (!schema.check(saved)) {
    throw new Error(`Invalid config in ${file}`);
  }
  return saved;
}

const timestamp = (s: string) => (/^\d+$/.test(s) ? Number(s) : Date.parse(s));

if (import.meta.main) {
  const [start, end, ...extra] = process.argv.slice(2);
  const from = timestamp(start ?? ""),
    to = end === undefined ? Math.floor(Date.now() / 60_000) * 60_000 : timestamp(end);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from >= to || extra.length) {
    throw new Error(
      "Usage: node scripts/sandbox-trial.ts FROM [TO] (ISO date or Unix milliseconds)",
    );
  }
  const { url, token } = config();
  const response = await fetch(
    `${url.replace(/\/$/, "")}/sandbox-provider/trial/report?from=${from}&to=${to}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!response.ok) {
    throw new Error(`Trial report: HTTP ${response.status} ${await response.text()}`);
  }
  process.stdout.write(`${formatTrial(await response.json())}\n`);
}
