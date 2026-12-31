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
          provider,
          event: str(),
          first: opt(bool()),
          startedAt: opt(int()),
          totalMs: opt(duration),
          from: opt(str()),
          stage: opt(str()),
          feature: opt(str()),
        },
        { open: true },
      ),
    ),
    meters: arr(
      obj(
        {
          ...row,
          provider,
          cost: nullable(num()),
          complete: bool(),
          problem: opt(str()),
          runningSeconds: opt(duration),
          sailUsage: opt(
            obj(
              {
                runningSeconds: duration,
                cpuSeconds: duration,
                memoryGiBSeconds: duration,
                diskGiBSeconds: duration,
                cpuUsd: duration,
                memoryUsd: duration,
                diskUsd: duration,
              },
              { open: true },
            ),
          ),
        },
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

type Scope = "all" | "trial";

const moveReasons = new Set(["desktop", "profile", "preview", "routing", "antigravity", "skills"]);
const stages = new Set(["prepare", "start", "restore", "profile", "launch", "project"]);
const commands = new Set([
  "npm test",
  "npm run check && npm test",
  "npm run check",
  "npm run check:rpc",
  "npm run check:specs",
  "npm run check:clients",
  "npm run test:state",
  "npm run test:offline",
  "npm run test:ui",
  "npm run test:loads",
  "npm run test:layout",
  "npm run test:e2e",
  "npm run test:e2e:smoke",
]);

function unresolved(events: Report["events"]) {
  const pending = new Map<string, number>();
  const terminal = new Set<string>();
  for (const e of events) {
    if (e.startedAt === undefined) {
      continue;
    }
    const attempt = `${key(e)}/${e.startedAt}`;
    if (e.event === "starting") {
      pending.set(attempt, e.startedAt);
    } else if (e.event === "ready" || e.event === "failed") {
      terminal.add(attempt);
    }
  }
  for (const attempt of terminal) {
    pending.delete(attempt);
  }
  if (!pending.size) {
    return "unresolved=0";
  }
  let oldest = Infinity;
  for (const start of pending.values()) {
    oldest = Math.min(oldest, start);
  }
  return `unresolved=${pending.size} (in progress or interrupted; oldest start ${new Date(oldest).toISOString()})`;
}

function problemLabel(problem: string | undefined): string {
  const known = new Set([
    "Missing meter credential",
    "No attributed meter row yet",
    "Sailbox resolves whole minutes only",
    "Could not read provider meter",
    "Invalid Cloudflare response",
    "Invalid Cloudflare usage",
    "Cloudflare row limit: query a shorter window",
    "Invalid E2B events",
    "Invalid E2B event",
    "Incomplete E2B event pages",
    "No E2B sandbox ID recorded",
    "Range exceeds E2B’s seven-day default event retention",
    "Missing E2B sandbox events",
    "Missing E2B execution details",
    "Awaiting E2B pause or kill",
    "No E2B execution in range",
  ]);
  const reasons = problem
    ?.split("; ")
    .filter((reason) => known.has(reason) || /^Meter HTTP \d{3}$/.test(reason));
  return reasons?.length ? `: ${reasons.join("; ")}` : "";
}

type Meter = Report["meters"][number];

function resourceLine(rows: Array<Meter>) {
  const total = rows.reduce((sum, row) => sum + (row.cost ?? 0), 0);
  const parts = [rows.some((row) => row.cost !== null) ? `$${total.toFixed(5)}` : "unavailable"];
  const partial = rows.some((row) => row.cost === null || !row.complete);
  if (partial) {
    parts.push("partial");
  }
  if (rows.every((row) => row.runningSeconds !== undefined)) {
    const hours = rows.reduce((sum, row) => sum + (row.runningSeconds ?? 0), 0) / 3600;
    parts.push(`${hours.toFixed(4)} machine-hours`);
    if (hours > 0 && !partial) {
      parts.push(`$${(total / hours).toFixed(4)}/machine-hour`);
    }
  }
  const usage = rows.flatMap((row) => (row.sailUsage ? [row.sailUsage] : []));
  if (usage.length === rows.length) {
    const sum = (field: keyof (typeof usage)[number]) => usage.reduce((n, u) => n + u[field], 0);
    parts.push(
      `CPU ${(sum("cpuSeconds") / 3600).toFixed(4)}h $${sum("cpuUsd").toFixed(5)}`,
      `RAM ${(sum("memoryGiBSeconds") / 3600).toFixed(4)} GiB-h $${sum("memoryUsd").toFixed(5)}`,
      `disk ${(sum("diskGiBSeconds") / 3600).toFixed(4)} GiB-h $${sum("diskUsd").toFixed(5)}`,
    );
  }
  return parts.join(", ");
}

function summarize(data: Report, arm: (typeof arms)[number], scope: Scope, agentCosts: boolean) {
  const agents = data.agents.filter((a) => a.arm === arm);
  const ids = new Set(agents.map((a) => a.agentId));
  const assigned = (r: { agentId: string }) => ids.has(r.agentId);
  const events = data.events.filter(assigned);
  const tests = data.tests.filter(assigned);
  const meters = data.meters.filter(assigned);
  const switched = agents.filter((a) => a.switchedAt !== undefined || a.provider !== arm).length;
  const hours = agents.reduce((sum, a) => sum + a.activeMs, 0) / 3_600_000;
  const lines = [
    `\n${arm}: ${agents.length} ${scope === "trial" ? "randomized" : "agents"}, ${switched} switched, ${hours.toFixed(4)} active agent-hours`,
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
      problems.push(
        `${meter.provider}: ${meter.cost === null ? "missing cost" : "incomplete meter"}${problemLabel(meter.problem)}`,
      );
    }
  }
  for (const pair of missing) {
    problems.push(`${pair.split("/")[0]}: missing meter`);
  }
  const partial = !!(stale || problems.length || !meters.length);
  const known = meters.some((m) => m.cost !== null);
  const money = known ? `$${cost.toFixed(5)}` : "unavailable";
  let rate = "unavailable";
  if (hours > 0 && !stale && known) {
    rate = partial
      ? `$${(Math.floor((cost / hours) * 10_000) / 10_000).toFixed(4)} (lower bound from known subtotal)`
      : `$${(cost / hours).toFixed(4)}`;
  }
  lines.push(
    `Sandbox cost: ${money}${partial ? " (partial data)" : ""}; per active agent-hour: ${rate}`,
  );
  for (const [actual, rows] of Map.groupBy(meters, (m) => m.provider)) {
    lines.push(`  ${actual}${actual === arm ? "" : " fallback"} meter: ${resourceLine(rows)}`);
    if (agentCosts) {
      for (const m of rows.toSorted((a, b) => (b.cost ?? -1) - (a.cost ?? -1))) {
        const label = /^[\da-f]{8}-[\da-f-]{27}$/i.test(m.agentId)
          ? m.agentId.slice(0, 8)
          : "unknown";
        lines.push(`    ${label}: ${resourceLine([m])}`);
      }
    }
  }
  for (const [problem, rows] of Map.groupBy(problems, (p) => p)) {
    lines.push(`  ${problem} (${rows.length})`);
  }
  const attempts = events.filter((e) => e.event === "starting");
  const ready = events.filter((e) => e.event === "ready");
  const starts = events.filter((e) => e.event === "started");
  const failed = events.filter((e) => e.event === "failed");
  const fallback = events.filter((e) => e.event === "fallback");
  lines.push(
    `attempts=${attempts.length}, starts=${starts.length}, ready=${ready.length}, failures=${failed.length} (agents=${new Set(failed.map((e) => e.agentId)).size}), fallbacks=${fallback.length}, ${unresolved(events)}`,
  );
  for (const [feature, rows] of Map.groupBy(fallback, (e) =>
    e.feature && moveReasons.has(e.feature) ? e.feature : "unknown",
  )) {
    lines.push(`  moved for ${feature}: ${rows.length}`);
  }
  for (const [stage, rows] of Map.groupBy(
    failed,
    (e) => `${e.provider}/${e.stage && stages.has(e.stage) ? e.stage : "unknown"}`,
  )) {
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
  for (const [command, rows] of Map.groupBy(tests, (t) =>
    commands.has(t.command) ? t.command : "other test",
  )) {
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

const schema = compile(report);

export function formatSandboxReport(value: unknown, scope: Scope, agentCosts = false): string {
  if (!schema.check(value)) {
    throw new Error(scope === "trial" ? "Invalid trial report" : "Invalid sandbox report");
  }
  const title =
    scope === "trial"
      ? "Sandbox trial by original assignment"
      : "Sandbox agents by provider (trial agents by original assignment)";
  return [
    `${title}: ${new Date(value.from).toISOString()} to ${new Date(value.to).toISOString()}`,
    ...arms.flatMap((arm) => summarize(value, arm, scope, agentCosts)),
  ].join("\n");
}

export function formatTrial(value: unknown) {
  return formatSandboxReport(value, "trial");
}
