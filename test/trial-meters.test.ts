import { expect, it } from "vite-plus/test";
import { trialMeters } from "../src/trial-meters.ts";
import type { TrialMeterRequest } from "../src/trial-meters.ts";

const from = Date.parse("2026-12-30T10:00:00Z");
const to = from + 3_600_000;
const keys = {
  account: "account",
  sailbox: "sail-token",
  cloudflare: "cf-token",
  e2b: "e2b-token",
};
const agents: TrialMeterRequest["agents"] = [
  { provider: "cloudflare", agentId: "cf" },
  { provider: "sailbox", agentId: "sail" },
  { provider: "e2b", agentId: "e", sandboxIds: ["vm", "vm"] },
];
const request = { from, to, agents };
const stop = {
  id: "stop",
  sandboxId: "vm",
  sandboxExecutionId: "run",
  type: "sandbox.lifecycle.paused",
  eventData: {
    execution: {
      started_at: new Date(from - 1000).toISOString(),
      execution_time: 3_601_000,
      vcpu_count: 2,
      memory_mb: 2048,
    },
  },
};
const cloud = {
  data: {
    viewer: {
      accounts: [
        {
          durableObjectsPeriodicGroups: [{ dimensions: { objectId: "do", name: "cf" } }],
          containersUsageAdaptiveGroups: ["do", "another"].map((instanceId) => ({
            dimensions: { instanceId },
            sum: { cpuTimeSec: 1, allocatedMemory: 2 ** 30, allocatedDisk: 1e9, txBytes: 1e9 },
          })),
        },
      ],
    },
  },
};

it("isolates credentials and prices only participating VMs before allowances", async () => {
  const calls: Array<[string, string | null, string | null]> = [];
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(init?.redirect).toBe("manual");
    const headers = new Headers(init?.headers);
    calls.push([url.host, headers.get("Authorization"), headers.get("X-API-Key")]);
    switch (url.host) {
      case "api.cloudflare.com":
        return Response.json(cloud);
      case "api.sailresearch.com":
        return Response.json({ id: "app_sail", name: "cloud-agents-runtime" });
      case "sailbox-api.sailresearch.com":
        return Response.json({
          group_by: "name",
          pricing_configured: true,
          has_more: false,
          groups: ["sail", "sail", "not-ours"].map((name) => ({
            key: name,
            name,
            cost_usd_nanos: 10_000_000,
          })),
        });
      default:
        return Response.json([stop, { ...stop, sandboxId: "not-ours" }, stop]);
    }
  };
  const rows = await trialMeters(request, keys, send, to);
  expect(calls).toEqual(
    expect.arrayContaining([
      ["api.cloudflare.com", "Bearer cf-token", null],
      ["api.e2b.dev", null, "e2b-token"],
      ["api.sailresearch.com", "Bearer sail-token", null],
      ["sailbox-api.sailresearch.com", "Bearer sail-token", null],
    ]),
  );
  expect(rows).toEqual([
    { provider: "cloudflare", agentId: "cf", complete: true, cost: expect.closeTo(0.02502257, 10) },
    { provider: "sailbox", agentId: "sail", complete: true, cost: 0.02 },
    {
      provider: "e2b",
      agentId: "e",
      complete: true,
      runningSeconds: 3600,
      cost: expect.closeTo(0.1332, 10),
    },
  ]);
});

it("paginates E2B, counts each execution once, clips both ends and identifies missing and open executions", async () => {
  const offsets: Array<string | null> = [];
  const send: typeof fetch = async (input) => {
    const params = new URL(String(input)).searchParams;
    offsets.push(params.get("offset"));
    return Response.json(
      offsets.length === 1
        ? Array.from({ length: 100 }, () => stop)
        : [
            {
              ...stop,
              sandboxExecutionId: "next",
              type: "sandbox.lifecycle.killed",
              eventData: {
                execution: {
                  ...stop.eventData.execution,
                  started_at: new Date(to - 1_800_000).toISOString(),
                },
              },
            },
            {
              ...stop,
              sandboxId: "open",
              type: "sandbox.lifecycle.resumed",
              timestamp: new Date(from).toISOString(),
            },
            { ...stop, sandboxId: "legacy", eventData: null },
          ],
    );
  };
  const rows = await trialMeters(
    {
      from,
      to,
      agents: [
        { provider: "e2b", agentId: "e", sandboxIds: ["vm", "open", "lost"] },
        { provider: "e2b", agentId: "old", sandboxIds: ["legacy"] },
        { provider: "e2b", agentId: "no-ids" },
      ],
    },
    keys,
    send,
    to,
  );
  expect(offsets).toEqual(["0", "100"]);
  expect(rows[0]).toMatchObject({
    complete: false,
    cost: expect.closeTo(0.1332 * 1.5, 10),
    runningSeconds: 5400,
    problem: expect.stringMatching(/Awaiting.*Missing/),
  });
  expect(rows[1]).toMatchObject({
    complete: false,
    cost: null,
    problem: "Missing E2B execution details",
  });
  expect(rows[2]).toMatchObject({
    complete: false,
    cost: null,
    problem: "No E2B sandbox ID recorded",
  });
});

it("does not conflate a missing key, missing attribution or an expired period with free usage", async () => {
  const rows = await trialMeters(
    request,
    { ...keys, sailbox: undefined },
    async (input) =>
      Response.json(
        String(input).includes("cloudflare") ? { data: { viewer: { accounts: [{}] } } } : [stop],
      ),
    to + 7 * 86_400_000,
  );
  expect(rows).toMatchObject([
    { complete: false, cost: null, problem: "No attributed meter row yet" },
    { complete: false, cost: null, problem: "Missing meter credential" },
    {
      complete: false,
      cost: expect.closeTo(0.1332, 10),
      problem: expect.stringContaining("retention"),
    },
  ]);
});

it("keeps errors private and failures local to one provider", async () => {
  const rows = await trialMeters(
    request,
    keys,
    async (input) => {
      if (String(input).includes("sailresearch")) {
        throw new Error(keys.sailbox);
      }
      if (String(input).includes("cloudflare")) {
        return Response.json({ errors: [{ message: keys.cloudflare }] });
      }
      return Response.json([stop]);
    },
    to,
  );
  expect(rows).toMatchObject([
    { complete: false, cost: null },
    { complete: false, cost: null },
    { complete: true },
  ]);
  expect(JSON.stringify(rows)).not.toContain("token");
});

it("attributes running seconds and hourly resource charges across repeated Sailbox names, without pricing a missing measurement as zero", async () => {
  const group = {
    name: "sail",
    key: "sail",
    cost_usd_nanos: 55_000_000,
    running_seconds: 1800,
    vcpu_seconds: 900,
    memory_gib_seconds: 5400,
    state_disk_gib_seconds: 3600,
  };
  async function read(complete: boolean) {
    const send: typeof fetch = async (input) =>
      String(input).includes("/spend?")
        ? Response.json({
            group_by: "name",
            pricing_configured: true,
            has_more: false,
            rates: {
              vcpu_hour_usd_nanos: 40_000_000,
              memory_gib_hour_usd_nanos: 20_000_000,
              state_disk_gib_hour_usd_nanos: 15_000_000,
            },
            groups: [
              group,
              { ...group, memory_gib_seconds: complete ? 5400 : null },
              { ...group, name: "other" },
            ],
          })
        : Response.json({ id: "app_sail", name: "cloud-agents-runtime" });
    return trialMeters(
      { ...request, agents: [{ agentId: "sail", provider: "sailbox" }] },
      keys,
      send,
      to,
    );
  }
  expect(await read(true)).toEqual([
    {
      provider: "sailbox",
      agentId: "sail",
      cost: 0.11,
      complete: true,
      runningSeconds: 3600,
      sailUsage: {
        runningSeconds: 3600,
        cpuSeconds: 1800,
        memoryGiBSeconds: 10_800,
        diskGiBSeconds: 7200,
        cpuUsd: 0.02,
        memoryUsd: 0.06,
        diskUsd: 0.03,
      },
    },
  ]);
  expect(await read(false)).toEqual([
    { provider: "sailbox", agentId: "sail", cost: 0.11, complete: true },
  ]);
});
