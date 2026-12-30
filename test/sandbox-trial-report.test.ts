import { describe, expect, it } from "vite-plus/test";
import { formatTrial } from "../scripts/sandbox-trial.ts";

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
  it("withholds rates on stale, absent or partial data and when there are no hours", () => {
    for (const changes of [
      { notCopied: [agentId] },
      { meters: [] },
      { meters: [{ ...meter, complete: false, problem: "lag" }] },
      { meters: [{ ...meter, cost: null }] },
      { agents: [{ ...agent, activeMs: 0 }] },
      { events: [{ ...sample, provider: "e2b", event: "started" }] },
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
