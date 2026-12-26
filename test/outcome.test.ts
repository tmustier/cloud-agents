import { describe, expect, it, vi } from "vite-plus/test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  attentionOf,
  automaticName,
  failureLine,
  judge,
  judgeContext,
  outcomeAlert,
  parseVerdict,
  stepOf,
} from "../src/outcome.ts";

const said = (text: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "small",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: 0,
});

const EXCHANGE = { task: "Fix the login", asked: "Fix the login", answer: "Done.\n\nOpen a PR?" };

describe("judging a run", () => {
  it("reads the model's verdict, also inside a code block", async () => {
    const answer = {
      title: "Login fix",
      status: "Asks whether to open a pull request",
      needsAnswer: true,
      replies: ["Yes", "No"],
    };
    const verdict = await judge(
      async () => said(`\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``),
      EXCHANGE,
    );
    expect(verdict).toEqual({
      title: "Login fix",
      line: "Asks whether to open a pull request",
      needsAnswer: true,
      replies: ["Yes", "No"],
    });
  });

  it("shows the agent when the model fails, answers nothing or answers something else", async () => {
    const unsure = { needsAnswer: true, replies: [], line: "Done." };
    expect(await judge(() => Promise.reject(new Error("overloaded")), EXCHANGE)).toEqual(unsure);
    for (const text of ["", "I think it is fine", '{"status":"Done"}', "{", "[]"]) {
      expect(await judge(async () => said(text), EXCHANGE)).toEqual(unsure);
    }
  });

  it("asks no model about a run without an answer", async () => {
    const complete = vi.fn(async () => said("{}"));
    const verdict = await judge(complete, { ...EXCHANGE, answer: "" });
    expect(verdict.needsAnswer).toBe(false);
    expect(complete).not.toHaveBeenCalled();
  });

  it("keeps three short replies on one line each, and drops those too long to send unread", () => {
    const replies = ["Yes,\ngo ahead", 4, "x".repeat(200), "No", "Later", "Never"];
    const verdict = parseVerdict(
      JSON.stringify({ needsAnswer: true, replies, status: "a ".repeat(200) }),
    );
    expect(verdict?.replies).toEqual(["Yes, go ahead", "No", "Later"]);
    expect(verdict?.line?.length).toBeLessThanOrEqual(120);
  });

  it("gives the model the end of a long answer, where a question stands", () => {
    const { messages } = judgeContext("t", "m", `${"x".repeat(50_000)}Shall I?`);
    const [message] = messages;
    expect(JSON.stringify(message)).toContain("Shall I?");
    expect(JSON.stringify(message).length).toBeLessThan(10_000);
  });
});

describe("what waits for the owner", () => {
  const idle = { status: "idle", pendingApprovals: 0, needsAnswer: false } as const;

  it("is unread until they look, and again after a later run", () => {
    expect(attentionOf(idle)).toEqual({});
    expect(attentionOf({ ...idle, saidAt: 5 })).toEqual({ unread: true });
    expect(attentionOf({ ...idle, saidAt: 5, seenAt: 5 })).toEqual({});
    expect(attentionOf({ ...idle, saidAt: 9, seenAt: 5 })).toEqual({ unread: true });
    expect(attentionOf({ ...idle, seenAt: 0 })).toEqual({ unread: true });
  });

  it("clears a question and a failure once seen, but not an approval", () => {
    const asks = { ...idle, needsAnswer: true, saidAt: 5 };
    const failed = { ...idle, status: "failed", saidAt: 5 } as const;
    expect(attentionOf(asks).needsYou).toBe("question");
    expect(attentionOf(failed).needsYou).toBe("failure");
    expect(attentionOf({ ...asks, seenAt: 6 })).toEqual({});
    expect(attentionOf({ ...failed, seenAt: 6 })).toEqual({});
    const waits = { ...idle, status: "waiting_approval", pendingApprovals: 1, seenAt: 6 } as const;
    expect(attentionOf(waits)).toEqual({ needsYou: "approval" });
  });

  it("leaves a running agent alone", () => {
    expect(attentionOf({ ...idle, status: "running", needsAnswer: true, saidAt: 5 })).toEqual({});
  });
});

it("says what a tool call does", () => {
  expect(stepOf("bash", { command: "cd /workspace && npm test\necho done" })).toBe("npm test");
  expect(stepOf("bash", { command: "# look around\nls" })).toBe("ls");
  expect(stepOf("edit", { path: "/workspace/src/agent.ts" })).toBe("Editing src/agent.ts");
  expect(stepOf("agent_start", { task: "x" })).toBe("Using agent start");
});

it("tells the owner the question, with the end of a long answer", () => {
  expect(outcomeAlert("Asks for a colour", "Red or blue?")).toBe(
    "**Asks for a colour**\n\nRed or blue?",
  );
  const long = outcomeAlert(undefined, `${"x".repeat(9000)}Red or blue?`);
  expect(long.length).toBeLessThan(3000);
  expect(long.endsWith("Red or blue?")).toBe(true);
});

it("says why a run failed in words", () => {
  const error = String.raw`400 {"type":"error","error":{"type":"x","message":"Your \"credit\" ran out"}}`;
  expect(failureLine(error)).toBe('Your "credit" ran out');
  expect(failureLine("turn limit")).toBe("turn limit");
});

it("knows a name nobody chose", () => {
  expect(automaticName("x".repeat(99))).toBe("x".repeat(60));
});
