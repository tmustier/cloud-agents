import { afterEach, expect, it, vi } from "vite-plus/test";
import { Control, objects, fake, nodeState } from "./node-worker.ts";
import type { AgentFleetReport } from "../src/protocol.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
  API_TOKEN: "test",
  SHARED_INSTRUCTIONS_URL: "",
});
const DAY = 86_400_000;
const START = Date.UTC(2027, 0, 3, 9);
const report: AgentFleetReport = {
  status: "idle",
  sandbox: false,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 0,
  updatedAt: START,
};

afterEach(() => {
  vi.useRealTimers();
});

it("starts an agent to propose edits a week after the text was first kept, and each week after, while that is on", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  const control = new Control(nodeState("control"), env);
  const start = vi.fn(async () => ({ operationId: "o" }));
  objects.Agent.getByName.mockReturnValue(fake({ start }));
  const { record } = control.spawnAgent({
    id: "one",
    owner: env.OWNER,
    requester: env.OWNER,
    task: "Task",
    name: "One",
    model: "test",
  });
  const weekly = () =>
    control
      .listAgents(env.OWNER, true)
      .filter(({ name }) => name.startsWith("How you decide"))
      .toSorted((a, b) => a.createdAt - b.createdAt);
  const tick = async (days: number) => {
    vi.setSystemTime(START + days * DAY);
    control.reportAgentState(env.OWNER, record.id, report);
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(weekly().length));
  };

  await tick(8);
  expect(weekly()).toEqual([]);

  expect(control.setHowOwnerDecides(env.OWNER, { text: "- **Finish it.**" })).toMatchObject({
    text: "- **Finish it.**",
    weekly: true,
  });
  expect((await control.instructions(env.OWNER)).decides).toBe("- **Finish it.**");
  await tick(14);
  expect(weekly()).toEqual([]);
  await tick(15);
  await tick(15.5);
  expect(weekly().map(({ task }) => task)).toEqual([
    expect.stringContaining("since 11 January 2027."),
  ]);

  control.setHowOwnerDecides(env.OWNER, { weekly: false });
  await tick(23);
  expect(weekly()).toHaveLength(1);
  control.setHowOwnerDecides(env.OWNER, { weekly: true });
  await tick(23.1);
  expect(weekly().map(({ task }) => task)).toEqual([
    expect.stringContaining("since 11 January 2027."),
    expect.stringContaining("since 18 January 2027."),
  ]);

  control.setHowOwnerDecides(env.OWNER, { text: "" });
  await tick(40);
  expect(weekly()).toHaveLength(2);
});

it("changes the text by an agent's edits only where each finds its place", () => {
  const control = new Control(nodeState("control"), env);
  control.setHowOwnerDecides(env.OWNER, { text: "- **Finish it.**" });
  expect(control.editHowOwnerDecides(env.OWNER, [{ old: "- **Gone.**", new: "x" }])).toEqual({
    error: expect.stringContaining("Read it again"),
  });
  expect(control.howOwnerDecides(env.OWNER).text).toBe("- **Finish it.**");
  expect(control.editHowOwnerDecides(env.OWNER, [{ new: "- **Show it.**" }])).toEqual({
    text: "- **Finish it.**\n- **Show it.**",
  });
});
