import { expect, it } from "vite-plus/test";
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
