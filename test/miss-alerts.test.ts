import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentFleetReport } from "../src/protocol.ts";
import type { Agent } from "./node-worker.ts";
import { Control, fake, nodeState, objects } from "./node-worker.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  DOMAIN: "agents.example",
  WORKER_ORIGIN: "",
});

const MODEL = "anthropic/claude-opus-5-5";

const nextDay = () => vi.setSystemTime(Date.now() + 86_400_000);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("has one agent look while a provider's hit rate is low, and tries again when it could not start", async () => {
  vi.useFakeTimers({ now: Date.parse("2027-01-01T12:00:00Z"), toFake: ["Date"] });
  const start = vi.fn<Agent["start"]>();
  objects.Agent.getByName.mockReturnValue(fake<Agent>({ start }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  const control = new Control(nodeState("control"), env);
  const { id } = control.spawnAgent({
    owner: "ada",
    requester: "ada",
    name: "Work",
    task: "Work",
    model: MODEL,
  }).record;
  const sent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  let times = 0;
  const use = async (cached: number, anew: number) => {
    vi.setSystemTime(Date.now() + 61_000);
    times += 1;
    sent.cacheRead += cached * 1e6;
    sent.cacheWrite += anew * 1e6;
    const expired = { times, tokens: sent.cacheWrite, cost: 1 };
    const report: AgentFleetReport = {
      status: "running",
      sandbox: false,
      pendingApprovals: 0,
      models: { [MODEL]: { ...sent } },
      misses: { [MODEL]: { expired } },
      usageInput: 0,
      usageOutput: 0,
      usageCost: 0,
      updatedAt: Date.now(),
    };
    control.reportAgentState("ada", id, report);
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  };
  await use(50, 40);
  await use(1000, 2);
  expect(start).not.toHaveBeenCalled();
  start.mockRejectedValueOnce(new Error("Not now"));
  await use(0, 100);
  expect(start).toHaveBeenCalledTimes(1);
  await use(0, 1);
  expect(start).toHaveBeenCalledTimes(2);
  await use(0, 50);
  const looks = () => control.listAgents("ada").filter(({ name }) => name.startsWith("Low cache"));
  expect(start).toHaveBeenCalledTimes(2);
  expect(looks()).toHaveLength(1);
  expect(looks()[0]?.task).toContain("the cache had run out after a pause");

  nextDay();
  await use(10, 190);
  expect(start).toHaveBeenCalledTimes(2);
  nextDay();
  await use(197, 3);
  await use(0, 40);
  expect(start).toHaveBeenCalledTimes(3);
  expect(looks()).toHaveLength(2);
});
