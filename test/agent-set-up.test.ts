import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { AgentDoc, ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vite-plus/test";
import { record, restore } from "./agent-restart.ts";
import { fake, objects, temporaryState } from "./node-worker.ts";
import type { Agent } from "./node-worker.ts";

const NO_INSTRUCTIONS = { shared: undefined, personal: undefined, decides: undefined };

/** https://github.com/tmustier/cloud-agents/issues/44 */
it("gives an agent its own model when it is read while its start still waits for the instructions", async () => {
  const instructions = Promise.withResolvers<typeof NO_INSTRUCTIONS>();
  const opened = Promise.withResolvers<void>();
  let starting: Promise<unknown> | undefined;
  let isOpen = false;
  // The first thing that `restore` does after this is what a reader does: it opens the agent's session.
  const reading = restore([], temporaryState(record.id), (control, _registry, _kv, agent) => {
    Object.assign(control, { instructions: () => instructions.promise });
    Object.assign(agent.harness, {
      root: () => opened.promise,
      agentOverDefaults: (change: unknown) => change,
    });
    starting = agent
      .start({ ...record, model: "openai-codex/gpt-6.3-astra" })
      .catch((error: unknown) => error);
  }).then((run) => {
    isOpen = true;
    return run;
  });
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(isOpen).toBe(false);
  instructions.resolve(NO_INSTRUCTIONS);
  const run = await reading;
  try {
    opened.resolve();
    await starting;
    const agent = await run.pi.snapshot(AgentDoc, ROOT_CONVERSATION_ID, context);
    expect(agent?.model).toMatchObject({
      provider: "openai-codex",
      modelId: "gpt-6.3-astra",
    });
    expect(run.state.storage.kv.get("beginsAs")).toBeUndefined();
  } finally {
    await run.close();
  }
});

/** https://github.com/tmustier/cloud-agents/issues/30 */
it("tells who started it that it was stopped, unless that one is stopped or archived with it", async () => {
  for (const along of [[], ["parent"]]) {
    const deliver = vi.fn<Agent["deliver"]>();
    objects.Agent.getByName.mockReturnValue(fake<Agent>({ deliver }));
    const run = await restore([], undefined, (control) => {
      Object.assign(control, { unwatch: async () => {}, setSchedules: async () => {} });
    });
    try {
      const { agent } = run;
      agent.sandbox.stop = async () => undefined;
      Object.assign(agent.harness, {
        wait: async () => ({ status: "unanswered", reason: "aborted" }),
      });
      await agent.deliver({
        id: "task",
        owner: record.owner,
        author: "parent",
        requester: "parent",
        source: "agent",
        text: "Review",
        replyTo: { agentId: "parent" },
      });
      await run.asleep;
      await agent.stop(record.owner, record.owner, along);
      expect(deliver).toHaveBeenCalledTimes(along.length === 0 ? 1 : 0);
    } finally {
      await run.close();
    }
  }
});
