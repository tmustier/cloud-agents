import { describe, expect, it } from "vite-plus/test";
import { formatTrial } from "../scripts/sandbox-trial.ts";
import { formatSandboxReport } from "../src/sandbox-report.ts";

const agentId = "a";
const provider = "sailbox";
const agent = { agentId, arm: provider, provider, activeMs: 1_800_000 };
const sample = { agentId, provider, at: 100 };
const meter = { agentId, provider, cost: 0.1, complete: true };
const data = { from: 0, to: 3_600_000, agents: [agent], meters: [meter], events: [], tests: [] };

describe("sandbox trial report", () => {
  it("keeps fallback costs and failures with the randomized arm, weighting hours rather than agents", () => {
    const result = formatTrial({
      ...data,
      agents: [
        { ...agent, provider: "cloudflare", switchedAt: 10 },
        { ...agent, agentId: "b", activeMs: 900_000 },
      ],
      meters: [meter, { ...meter, provider: "cloudflare", cost: 0.2 }],
      events: [
        { ...sample, event: "failed", stage: "restore" },
        { ...sample, event: "fallback" },
        { ...sample, event: "started", provider: "cloudflare" },
      ],
    });
    expect(result).toContain("cloudflare: 0 randomized");
    expect(result).toContain("sailbox: 2 randomized, 1 switched, 0.7500 active agent-hours");
    expect(result).toContain("Sandbox cost: $0.30000; per active agent-hour: $0.4000");
    expect(result).toContain("failures=1 (agents=1), fallbacks=1");
    expect(result).toContain("failed sailbox/restore: 1");
  });
  it("reports known move triggers including historical skills without leaking arbitrary text", () => {
    const result = formatTrial({
      ...data,
      events: ["skills", "desktop", "desktop", "private", undefined].map((feature) => ({
        ...sample,
        event: "fallback",
        feature,
      })),
    });
    expect(result).toContain("moved for skills: 1");
    expect(result).toContain("moved for desktop: 2");
    expect(result).toContain("moved for unknown: 2");
    expect(result).not.toContain("private");
  });
  it("uses cumulative launch and ready times separately, not usage samples or whole sessions", () => {
    const start = { ...sample, event: "started", first: false };
    const run = { agentId, at: 200, command: "npm test", failed: false, ms: 7000 };
    const result = formatTrial({
      ...data,
      events: [
        { ...start, from: "snapshot", totalMs: 3000 },
        { ...start, from: "memory", totalMs: 250 },
        { ...start, first: true, totalMs: 500 },
        { ...start, from: "memory" },
        { ...sample, event: "ready", totalMs: 4000 },
        { ...sample, event: "usage", totalMs: 100_000 },
      ],
      tests: [
        run,
        { ...run, ms: 9000 },
        { ...run, ms: 20, failed: true },
        { ...run, command: "npm run check", ms: 8 },
      ],
    });
    expect(result).toContain("first start: n=1 p50=0.500s");
    expect(result).toContain("memory wake: n=1 p50=0.250s p90=0.250s untimed=1");
    expect(result).toContain("other restart: n=1 p50=3.000s");
    expect(result).toContain("ready including setup: n=1 p50=4.000s");
    expect(result).toContain("npm test: n=2 p50=7.000s p90=9.000s, failed=1");
  });
  it("withholds rates on stale or absent data and when there are no hours", () => {
    for (const changes of [
      { notCopied: [agentId] },
      { meters: [] },
      { meters: [{ ...meter, complete: false }], notCopied: [agentId] },
      { meters: [{ ...meter, cost: null }] },
      { agents: [{ ...agent, activeMs: 0 }] },
      { meters: [{ ...meter, complete: false }], agents: [{ ...agent, activeMs: 0 }] },
    ]) {
      expect(formatTrial({ ...data, ...changes })).toContain("per active agent-hour: unavailable");
    }
    expect(formatTrial({ ...data, meters: [{ ...meter, cost: 0 }] })).toContain(
      "per active agent-hour: $0.0000",
    );
  });
  it("rejects invalid response values", () => {
    expect(() => formatTrial({ ...data, agents: [{ ...agent, activeMs: -10 }] })).toThrow(
      "Invalid trial report",
    );
  });
});

describe("shared sandbox report", () => {
  it("groups all activity by arm without claiming all agents were randomized", () => {
    const value = {
      ...data,
      agents: [
        { ...agent, provider: "cloudflare" },
        { ...agent, agentId: "second" },
      ],
    };
    const result = formatSandboxReport(value, "all");
    expect(result).toContain("sailbox: 2 agents, 1 switched");
    expect(result).not.toContain("randomized");
    expect(formatSandboxReport(value, "trial")).toEqual(formatTrial(value));
  });
  it("joins unresolved attempts by agent, provider and launch, even out of order", () => {
    const start = { ...sample, event: "starting", startedAt: 11 };
    const result = formatSandboxReport(
      {
        ...data,
        agents: [agent, { ...agent, agentId: "b" }],
        events: [
          { ...start, event: "ready" },
          start,
          { ...start, agentId: "b" },
          { ...start, provider: "cloudflare" },
          { ...start, startedAt: 20 },
          { ...start, startedAt: 20, event: "failed" },
          { ...start, startedAt: 9 },
          { ...start, startedAt: 9, event: "started" },
          { ...sample, event: "starting" },
        ],
      },
      "all",
    );
    expect(result).toContain("ready=1, failures=1");
    expect(result).toContain(
      "unresolved=3 (in progress or interrupted; oldest start 1970-01-01T00:00:00.009Z)",
    );
  });
  it("reports a lower bound on fresh partial costs, rounding down", () => {
    for (const changes of [
      { meters: [{ ...meter, complete: false }] },
      { meters: [meter, { ...meter, provider: "e2b", cost: null }] },
      { events: [{ ...sample, provider: "cloudflare", event: "started" }] },
    ]) {
      const result = formatSandboxReport(
        { ...data, ...changes, agents: [{ ...agent, activeMs: 2_160_000 }] },
        "all",
      );
      expect(result).toContain("per active agent-hour: $0.1666 (lower bound from known subtotal)");
    }
  });
  it("keeps raw tool and provider text and machine identifiers out of reports", () => {
    const result = formatSandboxReport(
      {
        ...data,
        meters: [{ ...meter, problem: "private billing detail", complete: false }],
        events: [{ ...sample, event: "failed", stage: "private text", machineId: "private id" }],
        tests: [{ ...sample, command: "npm test -- private", ms: 123, failed: true }],
      },
      "all",
    );
    expect(result).not.toContain("private");
    expect(result).toContain("other test: n=0, failed=1");
    expect(result).toContain("failed sailbox/unknown: 1");
  });
});

it("splits provider charges, keeps denominators separate and makes per-agent rows opt-in", () => {
  const id = "f2b1a6c8-3fc9-4546-aeb6-86d12a61dc76";
  const input = {
    ...data,
    agents: [{ ...agent, agentId: id }],
    meters: [
      {
        ...meter,
        agentId: id,
        runningSeconds: 7200,
        sailUsage: {
          runningSeconds: 7200,
          cpuSeconds: 1800,
          memoryGiBSeconds: 10_800,
          diskGiBSeconds: 7200,
          cpuUsd: 0.02,
          memoryUsd: 0.06,
          diskUsd: 0.02,
        },
      },
      { ...meter, provider: "cloudflare", agentId: id, cost: 0.25 },
    ],
  };
  const summary = formatSandboxReport(input, "trial");
  expect(summary).toContain("per active agent-hour: $0.7000");
  expect(summary).toContain(
    "sailbox meter: $0.10000, 2.0000 machine-hours, $0.0500/machine-hour, CPU 0.5000h $0.02000, RAM 3.0000 GiB-h $0.06000, disk 2.0000 GiB-h $0.02000",
  );
  expect(summary).toContain("cloudflare fallback meter: $0.25000");
  expect(summary).not.toContain("f2b1a6c8");
  const detail = formatSandboxReport(input, "trial", true);
  expect(detail).toContain("f2b1a6c8: $0.10000");
  expect(detail).not.toContain(id);
  expect(
    formatSandboxReport(
      {
        ...data,
        agents: [{ ...agent, agentId: "private" }],
        meters: [{ ...meter, agentId: "private", complete: false, runningSeconds: 3 }],
      },
      "trial",
      true,
    ),
  ).not.toMatch(/private|\/machine-hour/);
});
