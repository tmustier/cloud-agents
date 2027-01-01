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

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("has one agent look once a provider's misses pass the amount, and tries again when it could not start", async () => {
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
    model: "anthropic/claude-opus-5-5",
  }).record;
  let times = 0;
  const miss = async (cost: number) => {
    times += 1;
    const expired = { times, tokens: times * 50_000, cost };
    const report: AgentFleetReport = {
      status: "running",
      sandbox: false,
      pendingApprovals: 0,
      models: {},
      misses: { "anthropic/claude-opus-5-5": { expired } },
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
  await miss(299);
  expect(start).not.toHaveBeenCalled();
  start.mockRejectedValueOnce(new Error("Not now"));
  await miss(301);
  expect(start).toHaveBeenCalledTimes(1);
  await miss(302);
  expect(start).toHaveBeenCalledTimes(2);
  await miss(5000);
  expect(start).toHaveBeenCalledTimes(2);
  const looks = control.listAgents("ada").filter(({ name }) => name.startsWith("Cache misses"));
  expect(looks).toHaveLength(1);
  expect(looks[0]?.task).toContain("the cache had run out after a pause");
});
