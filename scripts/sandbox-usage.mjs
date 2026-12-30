#!/usr/bin/env node
// What the live sandboxes needed, from the `sandbox_started` and `sandbox_usage` events the Worker logs: how long a
// start took and what it was for, and the most memory and disk each sandbox used. For choosing their size and how long
// they stay up. Usage: node scripts/sandbox-usage.mjs [days]. Workers Logs keeps 7 days. In a cloud agent's sandbox
// the Cloudflare login is added to the request; elsewhere set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.

const days = Number(process.argv[2] ?? 7);
const token = process.env.CLOUDFLARE_API_TOKEN ?? "set-by-cloud-agents";
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const api = "https://api.cloudflare.com/client/v4";
const account =
  process.env.CLOUDFLARE_ACCOUNT_ID ??
  (await (await fetch(`${api}/accounts`, { headers })).json()).result[0].id;
const worker = process.env.CLOUD_AGENTS_WORKER ?? "cloud-agents";

async function events(name) {
  const to = Date.now();
  const found = [];
  // agent-default (not a user rule): 2026-12-27 — a day at a time, as one query returns at most 2000 events.
  for (let from = to - days * 86_400_000; from < to; from += 86_400_000) {
    const response = await fetch(
      `${api}/accounts/${account}/workers/observability/telemetry/query`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          queryId: `sandbox-usage-${name}`,
          timeframe: { from, to: Math.min(from + 86_400_000, to) },
          view: "events",
          limit: 2000,
          parameters: {
            filters: [
              { key: "$metadata.service", operation: "eq", type: "string", value: worker },
              { key: "event", operation: "eq", type: "string", value: name },
            ],
          },
        }),
      },
    );
    const body = await response.json();
    if (!body.success) {
      throw new Error(`Workers Logs refused the query: ${JSON.stringify(body.errors)}`);
    }
    found.push(
      ...(body.result?.events?.events ?? [])
        .map((event) => event.source)
        .filter((source) => source.event === name),
    );
  }
  return found;
}

function quantiles(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  return sorted.length === 0
    ? "none"
    : `n=${sorted.length} p50=${at(0.5)} p90=${at(0.9)} p99=${at(0.99)} max=${sorted.at(-1)}`;
}

const gib = (bytes) => Math.round((bytes / 2 ** 30) * 100) / 100;
const seconds = (ms) => Math.round(ms / 100) / 10;

const starts = await events("sandbox_started");
console.log(`Sandbox starts in the last ${days} days: ${starts.length}`);
const groups = Map.groupBy(starts, (start) => `${start.from}${start.hasBackup ? "+backup" : ""}`);
for (const [kind, group] of groups) {
  console.log(`  from ${kind}: total s ${quantiles(group.map((s) => seconds(s.totalMs)))}`);
  console.log(`    restoring the backup s ${quantiles(group.map((s) => seconds(s.restoreMs)))}`);
  console.log(
    `    setting up secrets and project s ${quantiles(group.map((s) => seconds(s.launchMs)))}`,
  );
}
const reasons = Map.groupBy(starts, (start) => start.reason);
console.log(
  `  what started them: ${[...reasons].map(([reason, group]) => `${reason} ${group.length}`).join(", ")}`,
);

const ready = await events("sandbox_ready");
const withProject = ready.filter((r) => r.projectMs !== undefined);
console.log(
  `  project set up, s after the start: ${quantiles(withProject.map((r) => seconds(r.projectMs)))}`,
);
const loaded = (await events("sandbox_kb")).filter((r) => r.kbBytes !== undefined);
console.log(
  `  knowledge base loaded, s on first use: ${quantiles(loaded.map((r) => seconds(r.kbMs)))}`,
);
const downloads = loaded.filter((r) => r.kbBytes > 0);
console.log(
  `    when it was downloaded, s: ${quantiles(downloads.map((r) => seconds(r.kbMs)))}, MB/s: ${quantiles(downloads.map((r) => Math.round(r.kbBytes / 1e3 / r.kbMs)))}`,
);
console.log(
  `    when the machine had it, s: ${quantiles(loaded.filter((r) => r.kbBytes === 0).map((r) => seconds(r.kbMs)))}`,
);

const usage = await events("sandbox_usage");
const peaks = new Map();
for (const sample of usage) {
  const was = peaks.get(sample.agentId);
  peaks.set(sample.agentId, {
    instance: sample.instance,
    peakAnon: Math.max(was?.peakAnon ?? 0, sample.peakAnon),
    diskUsed: Math.max(was?.diskUsed ?? 0, sample.diskUsed),
    oomKills: Math.max(was?.oomKills ?? 0, sample.oomKills),
  });
}
const each = [...peaks.values()];
console.log(`Agents measured: ${each.length}, from ${usage.length} samples, one at each backup`);
console.log(`  most memory programs held, GiB: ${quantiles(each.map((p) => gib(p.peakAnon)))}`);
console.log(
  `  most disk used, GB: ${quantiles(each.map((p) => Math.round(p.diskUsed / 1e8) / 10))}`,
);
console.log(
  `  agents where the kernel killed a program for memory: ${each.filter((p) => p.oomKills > 0).length}`,
);

const stops = await events("sandbox_stopped");
const id = (event) => `${event.agentId}:${event.startedAt}`;
const runs = new Map(
  starts
    .filter((s) => s.startedAt !== undefined)
    .map((s) => [
      id(s),
      {
        instance: s.instance,
        causes: new Set(),
        moves: new Set(),
        oomKills: 0,
        allocationUsd: 0,
      },
    ]),
);
for (const sample of [...usage, ...stops]) {
  const run = runs.get(id(sample));
  if (!run) {
    continue;
  }
  run.allocationUsd = Math.max(run.allocationUsd, sample.allocationUsd ?? 0);
  if (sample.event === "sandbox_stopped") {
    continue;
  }
  run.peakAnon = Math.max(run.peakAnon ?? 0, sample.peakAnon);
  run.diskUsed = Math.max(run.diskUsed ?? 0, sample.diskUsed);
  run.oomKills = Math.max(run.oomKills, sample.oomKills);
  if (sample.moveTo) {
    run.moves.add(sample.moveTo);
  }
  for (const cause of sample.causes ?? []) {
    run.causes.add(cause);
  }
}
console.log(
  `By size for ${runs.size} starts with lifetime IDs. Costs cover memory and disk through the last sample or stop, excluding CPU and egress.`,
);
for (const [instance, group] of Map.groupBy(runs.values(), (run) => run.instance)) {
  const measured = group.filter((run) => run.peakAnon !== undefined);
  const moves = measured.filter((run) => run.moves.size > 0);
  const targets = [...new Set(moves.flatMap((run) => [...run.moves]))].map(
    (size) => `${size} ${moves.filter((run) => run.moves.has(size)).length}`,
  );
  const causes = ["memory", "disk", "oom"].map(
    (cause) => `${cause} ${moves.filter((run) => run.causes.has(cause)).length}`,
  );
  const cost = group.reduce((sum, run) => sum + run.allocationUsd, 0);
  console.log(
    `  ${instance}: ${group.length} starts, ${measured.length} measured, $${cost.toFixed(4)} allocated`,
  );
  console.log(`    memory peaks, GiB: ${quantiles(measured.map((r) => gib(r.peakAnon)))}`);
  console.log(
    `    disk peaks, GB: ${quantiles(measured.map((r) => Math.round(r.diskUsed / 1e8) / 10))}`,
  );
  console.log(`    OOM kills: ${measured.reduce((n, r) => n + r.oomKills, 0)}`);
  console.log(
    `    would move up: ${moves.length} to ${targets.join(", ")} (${causes.join(", ")}; causes can overlap)`,
  );
}
