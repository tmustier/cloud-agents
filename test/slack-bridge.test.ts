import { expect, it, vi } from "vite-plus/test";
import { SLACK_SECRET, slackMention } from "./slack-event.ts";
import { Agent, Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";

it.each(["ada", "bob"])(
  "claims a new Slack thread for %s and keeps both posts while starting",
  async (first) => {
    const env = fake<Env>({
      OWNER: "ada",
      TIME_ZONE: "UTC",
      DOMAIN: "",
      PORTAL_DOMAIN: "",
      SHARED_INSTRUCTIONS_URL: "",
    });
    const directory = new Directory(nodeState("directory"), env);
    const ada = new Control(nodeState("control"), env);
    const bob = new Control(nodeState("owner:bob"), env);
    objects.Directory.getByName.mockReturnValue(directory);
    objects.Control.getByName.mockImplementation((name) => (name === "control" ? ada : bob));
    ada.putCredential("ada", "slack-signing-secret", { type: "api_key", key: SLACK_SECRET });
    const second = first === "ada" ? "bob" : "ada";
    for (const owner of [first, second, "disabled"]) {
      directory.upsertUser({ owner, slackUserId: `U${owner}` });
    }
    directory.disableUser("disabled");

    const deliver = vi.fn<Agent["deliver"]>(async ({ id }) => ({
      operationId: id ?? "",
      accepted: true,
    }));
    const agents = new Map<string, Agent>();
    objects.Agent.getByName.mockImplementation((id) => {
      let agent = agents.get(id);
      if (agent === undefined) {
        const state = nodeState(id);
        Object.assign(state.storage, {
          put: async (key: string, value: unknown) => state.storage.kv.put(key, value),
        });
        agent = new Agent(state, env);
        Object.assign(agent.harness, { root: async () => {} });
        agent.deliver = deliver;
        agents.set(id, agent);
      }
      return agent;
    });
    const beforeSpawn = Promise.withResolvers<"private">();
    Object.assign(directory, { defaultSharing: () => beforeSpawn.promise });
    const pending: Array<Promise<unknown>> = [];
    const ctx = fake<ExecutionContext>({
      waitUntil: (work: Promise<unknown>) => pending.push(work),
    });
    const post = async (user: string, ts: string, text: string) => {
      const request = await slackMention("https://offline.test", {
        user: `U${user}`,
        ts,
        thread_ts: "10.0",
        text,
      });
      expect((await worker.fetch(request, env, ctx)).status).toBe(200);
    };
    await post("unlinked", "10.0", "Not a member");
    await post("disabled", "10.01", "Disabled");
    await post(second, "10.1", "!status");
    await post(first, "10.2", "First");
    await post(second, "10.3", "Other owner");
    await post(first, "10.4", "!queue Next");
    expect(agents.size).toBe(0);
    beforeSpawn.resolve("private");
    await Promise.all(pending);
    const fleet = [...ada.listAgents("ada"), ...bob.listAgents("bob")];
    expect
      .soft(fleet.map(({ owner, requestId }) => ({ owner, requestId })))
      .toEqual([{ owner: first, requestId: "slack:C1:10.0" }]);
    expect([...agents.keys()]).toEqual(fleet.map(({ id }) => id));
    const toAgent = {
      owner: first,
      author: `slack:U${first}`,
      replyTo: { slack: { channel: "C1", threadTs: "10.0" } },
    };
    expect(
      deliver.mock.calls
        .map(([input]) => input)
        .sort((a, b) => String(a.id).localeCompare(String(b.id))),
    ).toMatchObject([
      { ...toAgent, id: "slack:10.2", text: "First", steer: true },
      { ...toAgent, id: "slack:10.4", text: "Next", steer: false },
    ]);
  },
);
