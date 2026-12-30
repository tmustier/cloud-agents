import { afterEach, expect, it, vi } from "vite-plus/test";
import { Control, fake, nodeState } from "./node-worker.ts";
import {
  requestedFeature,
  TrialHandoff,
  trialArm,
  needsFullImage,
  trialRequest,
  trialState,
} from "../src/sandbox-trial.ts";
import type { SpawnAgentInput } from "../src/control.ts";

const owner = "ada";
const env = fake<Env>({ OWNER: owner, TIME_ZONE: "UTC", PROFILE_KEY: "ab".repeat(32) });
const input = { owner, requester: owner, name: "one", task: "work", model: "test" };
const key = { type: "api_key", key: "example" } as const;
function control() {
  const state = nodeState("control");
  const c = new Control(state, env);
  c.putCredential(owner, "e2b", key);
  c.putCredential(owner, "sailbox", key);
  return { c, state };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("draws in equal thirds only until the owner's expiry and never rerolls a replay", () => {
  expect([0, 1 / 3, 2 / 3, 0.999].map(trialArm)).toEqual([
    "cloudflare",
    "e2b",
    "sailbox",
    "sailbox",
  ]);
  vi.useFakeTimers();
  const { c, state } = control();
  c.setSandboxProvider("e2b");
  expect(c.spawnAgent(input).record.sandboxTrial).toBeUndefined();
  expect(c.setSandboxTrial(Date.now())).toHaveProperty("error");
  const until = Date.now() + 1000;
  expect(c.setSandboxTrial(until)).toMatchObject({ trialUntil: until, provider: "e2b" });
  vi.spyOn(Math, "random").mockReturnValue(0.99);
  const args = { ...input, requestId: "first" };
  const { record } = c.spawnAgent(args);
  expect(record).toMatchObject({
    sandboxProvider: "sailbox",
    sandboxTrial: "sailbox",
    sandboxEgress: "proxy",
  });
  vi.setSystemTime(until);
  const next = new Control(state, env);
  expect(next.sandboxProvider().trialUntil).toBeUndefined();
  expect(next.spawnAgent(input).record).toMatchObject({ sandboxProvider: "e2b" });
  expect(next.spawnAgent(input).record.sandboxTrial).toBeUndefined();
  expect(next.spawnAgent({ ...args, sandboxProvider: "cloudflare" }).record).toMatchObject({
    id: record.id,
    sandboxTrial: "sailbox",
    sandboxProvider: "sailbox",
  });
  next.moveTrialToCloudflare(record.id, until);
  next.moveTrialToCloudflare(record.id, until + 100);
  const moved = next.spawnAgent(args).record;
  expect(moved).toMatchObject({ sandboxTrial: "sailbox", sandboxProvider: "cloudflare" });
  expect(moved.sandboxEgress).toBeUndefined();
  expect(
    state.storage.sql
      .exec("SELECT sandbox_switched_at AS at FROM agents WHERE id=?", record.id)
      .toArray(),
  ).toEqual([{ at: until }]);
});

it("respects explicit picks, requires both keys, and falls back without biasing the draw", () => {
  const { c } = control();
  c.setSandboxTrial(Date.now() + 60_000);
  for (const sandboxProvider of ["sailbox", "e2b", "cloudflare"] as const) {
    const record = c.spawnAgent({ ...input, task: "a desktop", sandboxProvider }).record;
    expect(record.sandboxProvider).toBe(sandboxProvider);
    expect(record.sandboxTrial).toBeUndefined();
    expect(() => c.moveTrialToCloudflare(record.id, Date.now())).toThrow("Not a trial");
  }
  c.deleteCredential(owner, "sailbox");
  expect(c.spawnAgent(input).record.sandboxTrial).toBeUndefined();
  expect(c.setSandboxTrial(null)).not.toHaveProperty("trialUntil");
  expect(c.setSandboxTrial(Date.now() + 60_000)).toHaveProperty("error");
});

it("reserves incompatible starts, including child tasks, for full-image sandboxes", () => {
  const { c } = control();
  c.setSandboxTrial(Date.now() + 60_000);
  const options: Array<Partial<SpawnAgentInput>> = [
    { model: "antigravity/pro" },
    { network: "on" },
    { network: "runner:home" },
    { task: "Open my desktop" },
    { task: "Build a preview" },
    { task: "Use my browser profile" },
  ];
  const parentId = c.spawnAgent(input).record.id;
  for (const option of options) {
    const { record } = c.spawnAgent({ ...input, parentId, ...option });
    expect(record.sandboxProvider).toBe("cloudflare");
    expect(record.sandboxTrial).toBeUndefined();
  }
  expect(c.spawnAgent({ ...input, target: "runner:home" }).record.sandboxProvider).toBeUndefined();
  for (const task of [
    "Use Chrome",
    "Use agent-browser for screenshots",
    "Run Playwright against headless Chromium",
    "Read /opt/skills/pdf/SKILL.md",
    "Generate a contract.docx",
    "Use the xlsx skill",
    "teach me a proof",
  ]) {
    expect(c.spawnAgent({ ...input, parentId, task }).record.sandboxTrial).toBeDefined();
  }
  expect(needsFullImage("Compare browser performance")).toBe(false);
  expect(
    needsFullImage("Run headless Chrome, Chromium, agent-browser, Playwright or Puppeteer"),
  ).toBe(false);
  expect(needsFullImage("Use my Chrome profile")).toBe(true);
  expect(needsFullImage("Open the desktop")).toBe(true);
  expect(needsFullImage("Run the unit tests")).toBe(false);
});

it("recognizes capability requests, not unrelated tools or checking a route", () => {
  expect(requestedFeature("ui", { kind: "desktop", data: {} })).toBe("desktop");
  expect(requestedFeature("ui", { kind: "desktop" })).toBeUndefined();
  expect(requestedFeature("ui", { kind: "desktop", data: null })).toBeUndefined();
  for (const tool of ["connect_account", "type_secret", "keep_secret"]) {
    expect(requestedFeature(tool, {})).toBe("desktop");
  }
  for (const command of [
    "cd /workspace && agent-browser open example.org",
    "which chromium",
    "command -v desktop",
    "rg 'cua-driver' README.md",
    "cat /opt/skills/docx/SKILL.md",
    "npm test -- playwright",
  ]) {
    expect(requestedFeature("bash", { command })).toBeUndefined();
    expect(requestedFeature("schedule", { script: command })).toBeUndefined();
  }
  for (const tool of ["read", "write", "edit"]) {
    expect(requestedFeature(tool, { path: "/opt/skills/docx/SKILL.md" })).toBeUndefined();
  }
  expect(requestedFeature("portal", { action: "open" })).toBe("preview");
  expect(requestedFeature("network_route", {})).toBeUndefined();
  expect(requestedFeature("bash", { command: "npm test" })).toBeUndefined();
});

it("finishes concurrent commands before one handoff, queues later commands, and permits retry after a save failure", async () => {
  const gate = new TrialHandoff();
  const end = Promise.withResolvers<void>();
  const finish = vi.fn(async () => {});
  const a = gate.run(async () => end.promise);
  const b = gate.run(async () => end.promise);
  const first = gate.move(finish);
  expect(gate.move(finish)).toBe(first);
  const after = gate.run(async () => expect(finish).toHaveBeenCalledOnce());
  expect(finish).not.toHaveBeenCalled();
  end.resolve();
  await Promise.all([a, b, first, after]);
  await expect(
    gate.move(async () => {
      throw new Error("save failed");
    }),
  ).rejects.toThrow("save failed");
  await gate.move(finish);
  expect(finish).toHaveBeenCalledTimes(2);
});

it("distinguishes trial reads from stopping and requires a real instant to start", () => {
  expect(trialRequest({})).toEqual({});
  expect(trialRequest({ until: null })).toEqual({ until: null });
  expect(trialRequest({ until: "2027-01-02T13:00:00+01:00" })).toEqual({
    until: Date.parse("2027-01-02T12:00:00Z"),
  });
  for (const args of [
    null,
    [],
    { until: false },
    { until: 0 },
    { until: "" },
    { until: "2027-01-02T13:00:00" },
    { until: "2027-02-29T12:00:00Z" },
    { owner: "another", until: null },
  ]) {
    expect(trialRequest(args)).toBeUndefined();
  }
});

it("only describes the trial for this owner, including a lost key and automatic expiry", () => {
  vi.useFakeTimers();
  const { c } = control();
  const until = Date.now() + 1000;
  const iso = new Date(until).toISOString();
  c.setSandboxTrial(until);
  expect(trialState(c.sandboxProvider())).toEqual({ active: true, until: iso });
  c.deleteCredential(owner, "sailbox");
  expect(trialState(c.sandboxProvider())).toEqual({
    active: false,
    until: iso,
    paused: "Missing Sailbox key",
  });
  vi.setSystemTime(until);
  expect(trialState(c.sandboxProvider())).toEqual({ active: false, until: null });
});
