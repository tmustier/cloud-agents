import { expect, it, vi } from "vite-plus/test";
import { signSlackRequest } from "../src/slack.ts";
import { Agent, Control, Directory, fake, nodeState, objects, worker } from "./node-worker.ts";
import { fc } from "./property.ts";
import { SLACK_SECRET } from "./slack-event.ts";

const env = fake<Env>({
  OWNER: "ada",
  TIME_ZONE: "UTC",
  DOMAIN: "",
  PORTAL_DOMAIN: "",
  SHARED_INSTRUCTIONS_URL: "",
});

function bridge() {
  const directory = new Directory(nodeState("directory"), env);
  const ada = new Control(nodeState("control"), env);
  objects.Directory.getByName.mockReturnValue(directory);
  objects.Control.getByName.mockReturnValue(ada);
  ada.putCredential("ada", "slack-signing-secret", { type: "api_key", key: SLACK_SECRET });
  directory.upsertUser({ owner: "ada", slackUserId: "Uada" });
  const pending: Array<Promise<unknown>> = [];
  const ctx = fake<ExecutionContext>({ waitUntil: (p: Promise<unknown>) => pending.push(p) });
  const post = async (event: {
    channel: string;
    ts: string;
    text: string;
    user: string;
    thread_ts?: string;
    files?: Array<object>;
  }) => {
    const body = JSON.stringify({
      type: "event_callback",
      event_id: `Ev${event.channel}:${event.ts}`,
      event: event.channel.startsWith("D")
        ? { ...event, type: "message", channel_type: "im" }
        : { ...event, type: "app_mention", text: `<@UBOT> ${event.text}` },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const request = new Request("https://offline.test/slack/events", {
      method: "POST",
      body,
      headers: {
        "x-slack-request-timestamp": timestamp,
        "x-slack-signature": await signSlackRequest(SLACK_SECRET, timestamp, body),
      },
    });
    expect((await worker.fetch(request, env, ctx)).status).toBe(200);
  };
  return { directory, ada, post, drain: () => Promise.all(pending.splice(0)) };
}

const channel = fc.constantFrom("C1", "D1");

it("keeps equal timestamps in different Slack channels distinct through replay, even across an upgrade", async () => {
  const { directory, ada, post, drain } = bridge();
  Object.assign(ada, { noteAsked: async () => {} });
  for (const name of ["D1", "C1"]) {
    directory.bindSlackThreadOwner(name, "10.0", "ada");
    ada.bindSlackThread(name, "10.0", "ada", "agent");
  }
  await fc.assert(
    fc.asyncProperty(
      fc.option(channel),
      fc.array(fc.record({ channel, acknowledge: fc.boolean() }), { maxLength: 7 }),
      fc.boolean(),
      fc.integer({ min: 11, max: 1_800_000_000 }),
      async (legacy, repeats, dmFirst, seconds) => {
        const ts = `${seconds}.000001`;
        const state = nodeState("agent");
        const { sql } = state.storage;
        const submitted = new Map<string, string>();
        const agent = new Agent(state, env);
        objects.Agent.getByName.mockClear().mockReturnValue(agent);
        Object.assign(agent.harness, {
          submit: async (text: string, { operationId }: { operationId: string }) => {
            const accepted = !submitted.has(operationId);
            if (accepted) {
              submitted.set(operationId, text);
            }
            return { operationId, accepted };
          },
        });
        if (legacy !== null) {
          sql.exec(
            `INSERT INTO pending_replies(operation_id, slack_channel, slack_thread_ts, created_at)
            VALUES (?, ?, '10.0', 1)`,
            `slack:${ts}`,
            legacy,
          );
          submitted.set(`slack:${ts}`, `From ${legacy}`);
        }
        const send = (name: string) =>
          post({
            channel: name,
            ts,
            thread_ts: "10.0",
            user: "Uada",
            text: `From ${name}`,
          });
        await Promise.all((dmFirst ? ["D1", "C1"] : ["C1", "D1"]).map(send));
        await drain();
        for (const retry of repeats) {
          if (retry.acknowledge) {
            sql.exec(
              "UPDATE pending_replies SET delivered_at=2 WHERE slack_channel=?",
              retry.channel,
            );
          }
          await send(retry.channel);
          await drain();
        }
        const rows = sql
          .exec<{ operation_id: string; slack_channel: string; slack_thread_ts: string }>(
            "SELECT operation_id, slack_channel, slack_thread_ts FROM pending_replies ORDER BY slack_channel",
          )
          .toArray();
        expect(
          rows.map((row) => [
            row.slack_channel,
            row.slack_thread_ts,
            submitted.get(row.operation_id),
          ]),
        ).toEqual([
          ["C1", "10.0", "From C1"],
          ["D1", "10.0", "From D1"],
        ]);
        expect(submitted.size).toBe(2);
      },
    ),
  );
});

const mention = fc.record({
  channel: fc.constantFrom("C1", "C2"),
  owner: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom("ada", "bob") },
    fc.constantFrom("disabled", "unlinked"),
  ),
  kind: fc.oneof(
    { weight: 3, arbitrary: fc.constantFrom("plain", "!queue", "steer:") },
    fc.constantFrom("file", "!ls", "!approvals", "!status", "!typo"),
  ),
});

it("lets the first eligible task claim each Slack thread, including while starts are in flight", async () => {
  const { directory, ada, post, drain } = bridge();
  const bob = new Control(nodeState("owner:bob"), env);
  ada.putCredential("ada", "anthropic", { type: "api_key", key: "test" });
  bob.putCredential("bob", "anthropic", { type: "api_key", key: "test" });
  objects.Control.getByName.mockImplementation((name) => (name === "control" ? ada : bob));
  directory.upsertUser({ owner: "bob", slackUserId: "Ubob" });
  directory.upsertUser({ owner: "disabled", slackUserId: "Udisabled" });
  directory.disableUser("disabled");
  const privateLists = [ada, bob].flatMap((control) => [
    vi.spyOn(control, "fleetText"),
    vi.spyOn(control, "approvals"),
  ]);
  let root = 10;
  await fc.assert(
    fc.asyncProperty(fc.array(mention, { minLength: 1, maxLength: 12 }), async (events) => {
      const thread = `${++root}.000000`;
      for (const read of privateLists) {
        read.mockClear();
      }
      const beforeStart = Promise.withResolvers<"private">();
      Object.assign(directory, { defaultSharing: () => beforeStart.promise });
      const agents = new Map<string, Agent>();
      const deliveries: Array<Parameters<Agent["deliver"]>[0] & { agentId: string }> = [];
      objects.Agent.getByName.mockClear().mockImplementation((id) => {
        let agent = agents.get(id);
        if (!agent) {
          agent = new Agent(nodeState(id), env);
          Object.assign(agent.harness, { root: async () => {} });
          agent.deliver = async (input) => {
            deliveries.push({ ...input, agentId: id });
            return { operationId: input.id ?? "", accepted: true };
          };
          agents.set(id, agent);
        }
        return agent;
      });
      const claims = new Map<string, string>();
      const expected = [];
      const replay = [];
      for (const [i, { channel, owner, kind }] of events.entries()) {
        const ts = `${root}.${String(i + 1).padStart(6, "0")}`;
        const task = kind === "plain" || kind === "!queue" || kind === "steer:";
        const words = `Post ${i}`;
        const event = {
          channel,
          user: `U${owner}`,
          ts,
          thread_ts: thread,
          text: kind === "plain" || kind === "file" ? words : task ? `${kind} ${words}` : kind,
          ...(kind === "file" && { files: [{ id: "F1" }] }),
        };
        await post(event);
        if (
          task &&
          (owner === "ada" || owner === "bob") &&
          (claims.get(channel) ?? owner) === owner
        ) {
          claims.set(channel, owner);
          replay.push(event);
          expected.push({
            owner,
            author: `slack:U${owner}`,
            text: words,
            steer: kind !== "!queue",
            replyTo: { slack: { channel, threadTs: thread } },
          });
        }
      }
      beforeStart.resolve("private");
      await drain();
      for (const read of privateLists) {
        expect(read).not.toHaveBeenCalled();
      }
      expect(agents.size).toBe(claims.size);
      const first = deliveries.splice(0).sort((a, b) => a.text.localeCompare(b.text));
      expect(new Set(first.map(({ id }) => id)).size).toBe(expected.length);
      expect(first).toMatchObject(expected.sort((a, b) => a.text.localeCompare(b.text)));
      for (const { agentId, owner, replyTo } of first) {
        expect(
          (owner === "ada" ? ada : bob).slackThread(replyTo?.slack?.channel ?? "", thread),
        ).toEqual({ agentId });
      }
      for (const event of replay.reverse()) {
        await post(event);
      }
      await drain();
      expect(deliveries.sort((a, b) => a.text.localeCompare(b.text))).toEqual(
        first.map(({ keepOnAbort: _ignored, ...input }) => input),
      );
    }),
  );
});
