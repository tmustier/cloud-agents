import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  afterSlackCardUpdate,
  SLACK_CARD_RETRY_MS,
  slackCardPhaseOf,
  SlackCardStore,
} from "../src/slack-card-store.ts";
import { nodeSql } from "./node-sql.ts";

const call = { agentId: "a", taskId: "1", key: "same" };
const token = async () => "bot";
const writers = async ({ agentId, taskId, key }: typeof call) =>
  agentId === call.agentId && taskId === call.taskId && key === call.key ? [{ name: "Alex" }] : [];
const sent = (ts: string) => ({ ok: true, channel: "D1", ts });
function fixture() {
  const sql = nodeSql();
  sql.exec("CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT)");
  sql.exec("INSERT INTO agents VALUES('a','Weekly report')");
  sql.exec(
    `CREATE TABLE approvals(agent_id TEXT, task_id TEXT, key TEXT,tool TEXT DEFAULT 'mail__send_email',arguments TEXT DEFAULT '{"to":"example@example.org","subject":"Weekly report","body":"Hello"}', draft TEXT, until INTEGER DEFAULT 500, decision TEXT, slack_actor TEXT, delivered_at INTEGER, withdrawn_at INTEGER)`,
  );
  sql.exec(
    `INSERT INTO approvals(agent_id,task_id,key) VALUES ('a','1','same'),('a','2','same'),('b','1','same'),('a','1','other')`,
  );
  const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", post);
  return { sql, post, store: new SlackCardStore(sql, writers) };
}
afterEach(() => {
  vi.unstubAllGlobals();
});
it("retires the automatic and requested copies of one exact call, even a post finishing after a CLI decision", async () => {
  const { sql, post, store } = fixture();
  store.keep(call, sent("auto"));
  store.keep(call, sent("command"));
  store.keep({ ...call, taskId: "2" }, sent("newTask"));
  store.keep({ ...call, agentId: "b" }, sent("otherAgent"));
  store.keep({ ...call, key: "other" }, sent("otherKey"));
  expect(store.next()).toBe(500);
  sql.exec(
    `UPDATE approvals SET decision='{"allow":true}', delivered_at=10 WHERE agent_id='a' AND task_id='1' AND key='same'`,
  );
  const restored = new SlackCardStore(sql, writers);
  expect(restored.next()).toBe(0);
  await restored.retireOne(token, 12);
  await restored.retireOne(token, 13);
  expect(restored.next()).toBe(500);
  restored.keep(call, sent("late"));
  await restored.retireOne(token, 15);
  expect(restored.next()).toBe(500);
  expect(post).toHaveBeenCalledTimes(3);
  for (const ts of ["auto", "command", "late"]) {
    expect(post).toHaveBeenCalledWith(
      "https://slack.com/api/chat.update",
      expect.objectContaining({ body: expect.stringContaining(`"ts":"${ts}"`) }),
    );
  }
  for (const [, init] of post.mock.calls) {
    expect(init.body).toContain("*Approved*");
    expect(init.body).toContain("Asked by Alex");
    expect(init.body).toContain("example@example.org");
    expect(init.body).not.toContain("actions");
    expect(init.body).not.toContain("<@");
  }
});
it("replaces an undelivered decision with withdrawal, including while the edit is in flight", async () => {
  const { sql, post, store } = fixture();
  store.keep(call, sent("card"));
  sql.exec(`UPDATE approvals SET decision='{"allow":false}', slack_actor='U1'`);
  post.mockImplementationOnce(async () => {
    sql.exec("UPDATE approvals SET withdrawn_at=16");
    return Response.json({ ok: true });
  });
  await store.retireOne(token, 15);
  expect(post.mock.calls[0]?.[1].body).toContain("*Declined* by <@U1>");
  expect(store.next()).toBe(0);
  await store.retireOne(token, 17);
  expect(post.mock.calls[1]?.[1].body).toContain("*Withdrawn*");
  expect(store.next()).toBeUndefined();
});
it("expires without an intervening owner action and retries only the failed copy", async () => {
  const { store, post, sql } = fixture();
  store.keep(call, sent("one"));
  store.keep(call, sent("two"));
  await store.retireOne(token, 499);
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce(new Response(null, { status: 429 }));
  await store.retireOne(token, 500);
  await store.retireOne(token, 501);
  const retry = new SlackCardStore(sql, writers).next();
  expect(retry).toBeGreaterThan(501);
  await store.retireOne(token, retry ?? 0);
  expect(post).toHaveBeenCalledTimes(3);
  expect(post.mock.calls[0]?.[1].body).toEqual(post.mock.calls[2]?.[1].body);
  expect(post.mock.calls[2]?.[1].body).toContain("*Expired*");
  expect(store.next()).toBeUndefined();
});
it("does not repeat a successful edit when the delivery receipt arrives", async () => {
  const { store, post, sql } = fixture();
  store.keep(call, sent("one"));
  sql.exec(`UPDATE approvals SET decision='{"allow":true}'`);
  await store.retireOne(token, 10);
  expect(store.next()).toBe(500);
  sql.exec("UPDATE approvals SET delivered_at=20");
  await store.retireOne(token, 20);
  expect(post).toHaveBeenCalledTimes(1);
  expect(store.next()).toBeUndefined();
});

it("projects SlackCardPhase and post-update transitions explicitly", () => {
  const base = {
    shown: 0,
    retryAt: 0,
    until: 500,
    deliveredAt: null,
    withdrawnAt: null,
    allow: null,
    wrote: null,
    actor: null,
  };
  expect(slackCardPhaseOf(base, 100)).toEqual({ kind: "waiting", wakeAt: 500 });
  expect(slackCardPhaseOf(base, 500)).toEqual({
    kind: "needs_update",
    resolution: { ended: "Expired" },
    dueAt: 500,
  });

  const decided = { ...base, allow: 1, actor: "U1" };
  expect(slackCardPhaseOf(decided, 100)).toEqual({
    kind: "needs_update",
    resolution: { allow: true, actor: "U1" },
    dueAt: 0,
  });
  expect(afterSlackCardUpdate(decided, { kind: "failed" }, 100)).toEqual({
    kind: "backoff",
    retryAt: 100 + SLACK_CARD_RETRY_MS,
  });
  expect(afterSlackCardUpdate(decided, { kind: "updated" }, 100)).toEqual({
    kind: "watch_delivery",
  });
  expect(afterSlackCardUpdate(decided, { kind: "gone" }, 100)).toEqual({
    kind: "retire",
  });
  expect(afterSlackCardUpdate({ ...decided, deliveredAt: 105 }, { kind: "updated" }, 110)).toEqual({
    kind: "retire",
  });

  const watching = { ...decided, shown: 1 };
  expect(slackCardPhaseOf(watching, 100)).toEqual({ kind: "watching_delivery", wakeAt: 500 });
  expect(slackCardPhaseOf({ ...watching, deliveredAt: 120 }, 130)).toEqual({
    kind: "ready_to_retire",
    dueAt: 0,
  });
  expect(slackCardPhaseOf({ ...watching, withdrawnAt: 120 }, 130)).toEqual({
    kind: "needs_update",
    resolution: { ended: "Withdrawn" },
    dueAt: 0,
  });
});
