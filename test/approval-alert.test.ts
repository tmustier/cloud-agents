import { describe, expect, it, vi } from "vite-plus/test";
import {
  approvalAlertStateOf,
  isAlertClaimActive,
  nextAlert,
  sendDueAlert,
  transitionApprovalAlert,
} from "../src/approval-alert.ts";
import type { ApprovalNotice } from "../src/approval-alert.ts";
import type { Delivery } from "../src/owner-message.ts";
import { nodeSql } from "./node-sql.ts";

const failed: Delivery = { kind: "failed", why: "Slack answered 503" };
const sent: Delivery = { kind: "delivered" };
const never: Delivery = { kind: "unavailable", why: "No route" };

function pending(at: number | null = 0, until = 86_400_000) {
  const sql = nodeSql();
  sql.exec(`CREATE TABLE approvals (
    agent_id TEXT, task_id TEXT, key TEXT, tool TEXT, arguments TEXT, draft TEXT,
    decision TEXT, withdrawn_at INTEGER, until INTEGER, alert_at INTEGER, alert_tries INTEGER DEFAULT 0,
    PRIMARY KEY (agent_id, task_id, key))`);
  sql.exec(
    `INSERT INTO approvals (agent_id, task_id, key, tool, arguments, draft, until, alert_at)
    VALUES ('a', '2', 'same', 'send', '{}', '{"subject":"Hello"}', ?, ?)`,
    until,
    at,
  );
  return sql;
}

describe("alerting the owner when an approval is first requested", () => {
  it("survives a restart with the same call and waits longer only after transient failures", async () => {
    const sql = pending();
    let now = 0;
    const tell = vi.fn(async (_notice: ApprovalNotice): Promise<Delivery> => failed);
    const run = () => sendDueAlert(sql, tell, () => now);
    expect(nextAlert(sql, now)).toBe(0);
    await run();
    expect(tell).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "a",
        taskId: "2",
        key: "same",
        tool: "send",
        draftJson: '{"subject":"Hello"}',
        argumentsJson: "{}",
      }),
    );
    now = 59_000;
    await run();
    expect(tell).toHaveBeenCalledTimes(1);
    expect(nextAlert(sql, now)).toBe(60_000);
    now = 60_000;
    tell.mockRejectedValueOnce(new Error("network interrupted"));
    await run();
    expect(nextAlert(sql, now)).toBe(180_000);
    now = 180_000;
    tell.mockResolvedValueOnce(sent);
    await run();
    expect(nextAlert(sql, now)).toBeUndefined();
    now = 500_000;
    await run();
    expect(tell).toHaveBeenCalledTimes(3);
  });

  it("does not send an old request again on upgrade or remind after a successful or unavailable delivery", async () => {
    for (const result of [sent, never]) {
      const sql = pending(null);
      const tell = vi.fn(async () => result);
      await sendDueAlert(sql, tell);
      expect(tell).not.toHaveBeenCalled();
      sql.exec("UPDATE approvals SET alert_at = 0");
      await sendDueAlert(sql, tell, () => 0);
      expect(nextAlert(sql, 0)).toBeUndefined();
      expect(tell).toHaveBeenCalledTimes(1);
    }
  });

  it("stops when decided, withdrawn, or expired, even while switching to Slack", async () => {
    for (const close of ["decision = 'yes'", "withdrawn_at = 5", "until = 0"]) {
      const sql = pending();
      const allowed: Array<boolean> = [];
      await sendDueAlert(
        sql,
        async ({ active }) => {
          allowed.push(active());
          sql.exec(`UPDATE approvals SET ${close}`);
          allowed.push(active());
          return failed;
        },
        () => 0,
      );
      expect(allowed).toEqual([true, false]);
      expect(nextAlert(sql, 60_000)).toBeUndefined();
      const tell = vi.fn(async () => sent);
      await sendDueAlert(sql, tell, () => 60_000);
      expect(tell).not.toHaveBeenCalled();
    }
    const sql = pending(0, 60_000);
    await sendDueAlert(
      sql,
      async () => failed,
      () => 0,
    );
    expect(nextAlert(sql, 0)).toBeUndefined();
  });

  it("claims one attempt before network I/O and remembers acceptance before Slack registers its thread", async () => {
    const sql = pending();
    const post = Promise.withResolvers<Delivery>();
    const competing = vi.fn(async () => failed);
    const inFlight = sendDueAlert(
      sql,
      async (notice) => {
        await sendDueAlert(sql, competing, () => 1000);
        notice.sent();
        return post.promise;
      },
      () => 0,
    );
    await vi.waitFor(() => expect(nextAlert(sql, 1)).toBeUndefined());
    expect(competing).not.toHaveBeenCalled();
    post.reject(new Error("thread registration failed"));
    await inFlight;
    expect(nextAlert(sql, 60_000)).toBeUndefined();
  });

  it("does not confuse two identical calls for the same agent", async () => {
    const sql = pending();
    sql.exec(`INSERT INTO approvals (agent_id, task_id, key, tool, arguments, until, alert_at)
      VALUES ('a', '3', 'same', 'send', '{}', 86400000, 5)`);
    await sendDueAlert(
      sql,
      async () => failed,
      () => 0,
    );
    await sendDueAlert(
      sql,
      async () => sent,
      () => 5,
    );
    expect(nextAlert(sql, 5)).toBe(60_000);
    const tell = vi.fn(async () => sent);
    await sendDueAlert(sql, tell, () => 60_000);
    expect(tell).toHaveBeenCalledWith(expect.objectContaining({ taskId: "2" }));
    expect(nextAlert(sql, 60_000)).toBeUndefined();
  });

  it("projects explicit ApprovalAlertState and transitions schedule purely", () => {
    const base = { decision: null, withdrawnAt: null, until: 1000, alertAt: 100, alertTries: 0 };
    expect(approvalAlertStateOf(base, 50)).toEqual({ kind: "scheduled", at: 100, tries: 0 });
    expect(approvalAlertStateOf(base, 100)).toEqual({ kind: "due", at: 100, tries: 0 });
    expect(approvalAlertStateOf({ ...base, alertAt: null }, 100)).toEqual({ kind: "done" });
    expect(approvalAlertStateOf({ ...base, alertAt: 1000 }, 100)).toEqual({ kind: "done" });
    expect(approvalAlertStateOf({ ...base, decision: '{"allow":true}' }, 100)).toEqual({
      kind: "closed",
    });
    expect(approvalAlertStateOf({ ...base, withdrawnAt: 90 }, 100)).toEqual({ kind: "closed" });
    expect(approvalAlertStateOf(base, 1000)).toEqual({ kind: "closed" });

    // Claiming before due is a no-op; claiming when due bumps tries and schedules retry.
    expect(transitionApprovalAlert(base, { kind: "claim", now: 50 })).toEqual({
      alertAt: 100,
      alertTries: 0,
    });
    const claimed = transitionApprovalAlert(base, { kind: "claim", now: 100 });
    expect(claimed.alertTries).toBe(1);
    expect(claimed.alertAt).toBeGreaterThan(100);
    const inFlight = { ...base, ...claimed };
    expect(isAlertClaimActive(inFlight, 1, 100)).toBe(true);
    expect(isAlertClaimActive(inFlight, 2, 100)).toBe(false);
    expect(isAlertClaimActive({ ...inFlight, withdrawnAt: 105 }, 1, 105)).toBe(false);

    // Failed or thrown keeps retry armed; delivered, unavailable, or accepted clears alertAt.
    expect(transitionApprovalAlert(inFlight, { kind: "delivery", outcome: "failed" })).toEqual(
      claimed,
    );
    expect(transitionApprovalAlert(inFlight, { kind: "thrown" })).toEqual(claimed);
    expect(transitionApprovalAlert(inFlight, { kind: "delivery", outcome: "delivered" })).toEqual({
      alertAt: null,
      alertTries: 1,
    });
    expect(transitionApprovalAlert(inFlight, { kind: "delivery", outcome: "unavailable" })).toEqual(
      {
        alertAt: null,
        alertTries: 1,
      },
    );
    expect(transitionApprovalAlert(inFlight, { kind: "accepted" })).toEqual({
      alertAt: null,
      alertTries: 1,
    });
  });
});
