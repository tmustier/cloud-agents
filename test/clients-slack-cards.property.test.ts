import { rejects } from "node:assert/strict";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { SlackCardStore } from "../src/slack-card-store.ts";
import { Control, fake, nodeState } from "./node-worker.ts";
import { fc } from "./property.ts";

function fixture() {
  const state = nodeState("control");
  const control = new Control(state, fake<Env>({ OWNER: "ada", TIME_ZONE: "UTC" }));
  control.putCredential("ada", "slack-bot", { type: "api_key", key: "test" });
  const { sql } = state.storage;
  return { control, sql, reopen: () => new SlackCardStore(sql, async () => []) };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const transient = fc.oneof(
  fc.constant(429),
  fc.integer({ min: 500, max: 599 }),
  fc.constantFrom("ratelimited", "request_timeout", "internal_error"),
);

it("asks for retries only on passing Slack errors, even when HTTP and JSON disagree", async () => {
  const { control } = fixture();
  const send = () => control.postSlackReply("ada", "C1", "1.0", "Hi");
  await fc.assert(
    fc.asyncProperty(
      fc.array(transient, { maxLength: 5 }),
      fc.constantFrom("ok", "channel_not_found", "invalid_auth"),
      async (errors, last) => {
        const fetch = vi.fn();
        vi.stubGlobal("fetch", fetch);
        for (const error of errors) {
          fetch.mockResolvedValueOnce(
            typeof error === "number"
              ? Response.json({ ok: true }, { status: error })
              : Response.json({ ok: false, error }),
          );
          await rejects(send());
        }
        fetch.mockResolvedValueOnce(
          Response.json(last === "ok" ? { ok: true } : { ok: false, error: last }),
        );
        expect(await send()).toBe(last === "ok");
        expect(fetch).toHaveBeenCalledTimes(errors.length + 1);
      },
    ),
  );
});

const call = fc.record({
  agentId: fc.constantFrom("a", "b"),
  taskId: fc.constantFrom("1", "2"),
  key: fc.constantFrom("x", "y"),
  verdict: fc.constantFrom("Approved", "Declined", "Expired", "Withdrawn"),
  copies: fc.array(fc.record({ late: fc.boolean(), failures: fc.nat(2) }), {
    minLength: 1,
    maxLength: 3,
  }),
});

it("retires every posted Slack copy for the right call and retries only failed edits across restarts", async () => {
  const { control, sql, reopen } = fixture();
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(call, {
        minLength: 1,
        maxLength: 6,
        selector: ({ agentId, taskId, key }) => `${agentId}:${taskId}:${key}`,
      }),
      async (calls) => {
        sql.exec("DELETE FROM slack_cards");
        sql.exec("DELETE FROM approvals");
        const expected = new Map<string, string>();
        const retries = new Map<string, number>();
        for (const { agentId, taskId, key, verdict, copies } of calls) {
          sql.exec(
            `INSERT INTO approvals(agent_id,task_id,key,tool,arguments,created_at,until)
          VALUES(?,?,?,'mail__send_email','{}',0,100)`,
            agentId,
            taskId,
            key,
          );
          const sendCopies = async (late: boolean) => {
            for (const copy of copies.filter((c) => c.late === late)) {
              const channel = expected.size % 2 === 0 ? "D1" : "D2";
              const ts = `${Math.floor(expected.size / 2) + 1}.1`;
              vi.stubGlobal("fetch", async () => Response.json({ ok: true, channel, ts }));
              expect(
                await control.postSlackReply("ada", channel, "1.0", "Please decide", "[]", {
                  agentId,
                  taskId,
                  key,
                }),
              ).toBe(true);
              expected.set(`${channel}:${ts}`, verdict);
              retries.set(`${channel}:${ts}`, copy.failures);
            }
          };
          await sendCopies(false);
          const decided = verdict === "Approved" || verdict === "Declined";
          sql.exec(
            `UPDATE approvals SET decision=?, delivered_at=?, withdrawn_at=? WHERE agent_id=? AND task_id=? AND key=?`,
            decided ? JSON.stringify({ allow: verdict === "Approved" }) : null,
            decided ? 1 : null,
            verdict === "Withdrawn" ? 1 : null,
            agentId,
            taskId,
            key,
          );
          await sendCopies(true);
        }
        const edited = new Map<string, string>();
        const attempts = [...retries.values()].reduce((sum, n) => sum + n + 1, 0);
        const edits: Array<{ id: string; verdict: string; body: string; ok: boolean }> = [];
        vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
          const body = String(init.body);
          const { channel, ts, text }: { channel: string; ts: string; text: string } =
            JSON.parse(body);
          const id = `${channel}:${ts}`;
          const left = retries.get(id) ?? 0;
          edits.push({ id, verdict: text.split(":")[0] ?? "", body, ok: left === 0 });
          if (left > 0) {
            retries.set(id, left - 1);
            return new Response(null, { status: 429 });
          }
          return Response.json({ ok: true });
        });
        let now = 2;
        for (let i = 0; i < attempts; i++) {
          const store = reopen();
          const due = store.next();
          if (due === undefined) {
            throw new Error("Lost a Slack edit");
          }
          now = Math.max(now, due);
          await store.retireOne(async () => "test", now);
          const edit = edits[i];
          if (!edit) {
            throw new Error("No edit when due");
          }
          expect(edited.has(edit.id)).toBe(false);
          expect(edit.verdict).toBe(expected.get(edit.id));
          expect(edit.body).not.toContain('"actions"');
          if (edit.verdict === "Expired") {
            expect(now).toBeGreaterThanOrEqual(100);
          }
          if (edit.ok) {
            edited.set(edit.id, edit.verdict);
          }
        }
        expect(edits).toHaveLength(attempts);
        expect(edited).toEqual(expected);
        expect(reopen().next()).toBeUndefined();
      },
    ),
  );
});
