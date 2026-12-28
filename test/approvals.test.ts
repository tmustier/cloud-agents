import type { JsonObject } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vite-plus/test";
import {
  approvalPrompts,
  approvalToDecide,
  onlyCall,
  readAskingCall,
  resultTask,
  viewOf,
  WHOLE_KEY,
} from "../src/approvals";
import type { ApprovalRecord } from "../src/approvals";
import { isJsonObject } from "../src/parse";
import { buildApprovalBlocks, parseSlackInteractionPayload } from "../src/slack";

const KEY = "ab".repeat(32);

function asked(agentId: string, more: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    owner: "ada",
    requester: "ada",
    agentId,
    taskId: "1",
    key: KEY,
    tool: "send",
    argumentsJson: "{}",
    until: 100,
    createdAt: 1,
    ...more,
  };
}

function decide(rows: Array<ApprovalRecord>, of?: { agentId: string; taskId: string }) {
  const pending = rows.filter((row) => row.decision === undefined && row.until > 10);
  return approvalToDecide({ pending, recent: rows }, { prefix: KEY, allow: true, of }, 10).agentId;
}

/** What Slack sends when Approve is pressed on the card for `row`. */
function pressed(row: ApprovalRecord) {
  const buttons = buildApprovalBlocks({ agentName: "A", view: viewOf(row), ...row }).flatMap(
    ({ elements }) => (Array.isArray(elements) ? elements : []),
  );
  const button = buttons.find((one) => isJsonObject(one) && one["action_id"] === "approval_allow");
  const payload = JSON.stringify({ type: "block_actions", user: { id: "U1" }, actions: [button] });
  return parseSlackInteractionPayload(`payload=${encodeURIComponent(payload)}`);
}

describe("which call a decision is about", () => {
  it("needs both parts or neither, and both from the page", () => {
    const whole = { agentId: "a", taskId: "1" };
    expect(readAskingCall({ allow: true, ...whole }, true)).toEqual(whole);
    expect(readAskingCall({ allow: true }, false)).toBeUndefined();
    expect(readAskingCall({ allow: true }, true)).toBeInstanceOf(Error);
    const parts: Array<JsonObject> = [
      { agentId: "a" },
      { taskId: "1" },
      { agentId: "a", taskId: 1 },
      { agentId: null, taskId: null },
      { agentId: "", taskId: "1" },
    ];
    for (const part of parts) {
      expect(readAskingCall(part, false)).toBeInstanceOf(Error);
      expect(readAskingCall(part, true)).toBeInstanceOf(Error);
    }
  });

  it("tells calls with the same arguments apart", () => {
    const rows = [asked("a"), asked("b"), asked("a", { taskId: "2" })];
    expect(decide(rows, { agentId: "b", taskId: "1" })).toBe("b");
    expect(() => decide(rows)).toThrow("matches 3 approvals");
  });

  it("never decides another call when the one it names is gone or was never there", () => {
    for (const gone of [
      asked("a", { decision: { allow: true, at: 5 }, deliveredAt: 6 }),
      asked("a", { until: 5 }),
      asked("a", { withdrawnAt: 5 }),
      asked("a", { decision: { allow: true, at: 4 }, withdrawnAt: 5 }),
    ]) {
      expect(() => decide([gone, asked("b")], { agentId: "a", taskId: "1" })).toThrow(
        "No pending approval",
      );
    }
    expect(() => decide([asked("b")], { agentId: "b", taskId: "9" })).toThrow(
      "No pending approval",
    );
    expect(decide([asked("b")])).toBe("b");
  });

  it("tells an agent again of a decision that did not reach it, but does not change it", () => {
    const of = { agentId: "a", taskId: "1" };
    expect(decide([asked("a", { decision: { allow: true, at: 5 } })], of)).toBe("a");
    expect(() => decide([asked("a", { decision: { allow: false, at: 5 } })], of)).toThrow(
      "already refused",
    );
  });

  it("refuses a Slack card whose call was decided on the page, though another waits for the same", () => {
    const refused = asked("a", { decision: { allow: false, at: 5 }, deliveredAt: 6 });
    const action = pressed(refused);
    expect(action?.of).toEqual({ agentId: "a", taskId: "1" });
    expect(() => decide([refused, asked("b")], action?.of)).toThrow("No pending approval");
    expect(decide([asked("a"), asked("b")], action?.of)).toBe("a");
  });

  it("takes a whole key alone only if one call ever had it", () => {
    const over = asked("a", { decision: { allow: false, at: 5 }, deliveredAt: 6 });
    expect(onlyCall([asked("a")], KEY)).toMatchObject({ agentId: "a", taskId: "1" });
    expect(() => onlyCall([], KEY)).toThrow("No pending approval");
    for (const first of [over, asked("a", { until: 5 }), asked("a")]) {
      expect(() => onlyCall([first, asked("b")], KEY)).toThrow("more than once");
    }
    expect(WHOLE_KEY.test(KEY)).toBe(true);
    expect(WHOLE_KEY.test(KEY.slice(0, 8))).toBe(false);
  });
});

const message = (id: number, author: string, source = "user", kind = "cloud.message") => ({
  id,
  kind,
  data: { author, source },
});

describe("the people behind one approval", () => {
  it("only links the first placed message per writer, not a withdrawn message or a wake", () => {
    const owner = message(1, "ada");
    const ignored = [
      message(2, "alex", "user", "cloud.withdrawn"),
      message(3, "agent", "agent"),
      message(4, "watch", "webhook"),
      message(9, "daily", "schedule"),
    ];
    expect(approvalPrompts("ada", ignored)).toBeUndefined();
    expect(approvalPrompts("ada", [owner, ...ignored])).toBeUndefined();
    expect(
      approvalPrompts("ada", [
        owner,
        ...ignored,
        message(5, "alex"),
        message(6, "ada"),
        message(7, "cy"),
        message(8, "alex"),
      ]),
    ).toEqual([
      { author: "ada", entry: 1 },
      { author: "alex", entry: 5 },
      { author: "cy", entry: 7 },
    ]);
  });
  it("matches nested approvals to their outer result rather than another identical call", () => {
    const calls = [
      { taskId: 3, parentTaskId: 1 },
      { taskId: 4, parentTaskId: 2 },
      { taskId: 5, parentTaskId: 3 },
    ];
    expect(resultTask(5, calls)).toBe("1");
    expect(resultTask(4, calls)).toBe("2");
    expect(resultTask(3, calls)).toBe("1");
    expect(resultTask(6)).toBe("6");
  });
});
