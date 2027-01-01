import type { AssistantMessage } from "@earendil-works/pi-ai";
import { expect, it, vi } from "vite-plus/test";
import { moveLine, moveOf } from "../clients/pi-roam/shared/whose-move";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model";
import { endedOnFailedStep, lastSaid, previousAnswer, saidInRun } from "../src/last-said";
import { leftUndone } from "../src/plan";
import { judge, outcomeAlert } from "../src/outcome";
import { IDLE } from "../src/timeline";
import { toTimelineEntries } from "../src/timeline-view";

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

const asked = {
  id: 1,
  kind: "cloud.message",
  data: { source: "user" },
  model: [{ role: "user" as const, content: "Upgrade the library", timestamp: 1 }],
};
const entry = (id: number, message: AssistantMessage) => ({
  id,
  kind: "pi.assistant",
  model: [message],
});
const progress = entry(2, said("I'll check the version."));

it("keeps a progress report out of the judge, the shared CLI/list line and alert when the final answer is empty", async () => {
  const items = [entry(3, { ...said(""), content: [] }), progress, asked];
  const { answer, settledBy, through } = lastSaid(items);
  const complete = vi.fn(async () => said("unexpected verdict"));
  const text = answer?.text ?? "";
  const { line } = await judge(complete, { asked: "Upgrade the library", answer: text });
  expect(complete).not.toHaveBeenCalled();
  expect(moveLine(moveOf({ status: "idle", pendingApprovals: 0, activity: line }))).toBe(
    "Done · Finished without an answer",
  );
  expect(outcomeAlert(line, text)).toBe("**Finished without an answer**");
  expect(settledBy).toBe(3);
  expect(through).toBe(3);
  const rows = rowsOf(toTimelineEntries(items.reverse()), IDLE);
  expect(withTurns(rows, false).map((row) => row.kind)).toEqual(["message", "turn"]);
});

it("keeps failed work available inside the fold with the failure outside", () => {
  const failure = entry(3, { ...said(""), stopReason: "error", errorMessage: "Overloaded" });
  const rows = rowsOf(toTimelineEntries([asked, progress, failure]), IDLE);
  expect(withTurns(rows, false).map((row) => row.kind)).toEqual(["message", "turn", "error"]);
  expect(withTurns(rows, true).map((row) => row.kind)).toEqual(["message", "answer", "error"]);
  expect(lastSaid([failure, progress, asked]).answer).toBeUndefined();
  const done = entry(4, said("Done"));
  expect(lastSaid([done, failure, progress, asked]).answer?.text).toBe("Done");
  expect(
    withTurns(rowsOf(toTimelineEntries([asked, progress, failure, done]), IDLE), false),
  ).toMatchObject([{ kind: "message" }, { kind: "turn" }, { kind: "answer", text: "Done" }]);
});

it("does not promote the last tool request after a failure without a final model entry", () => {
  const step = entry(3, {
    ...said(""),
    stopReason: "toolUse",
    content: [
      { type: "text", text: "Checking" },
      { type: "toolCall", id: "c", name: "bash", arguments: {} },
    ],
  });
  expect(lastSaid([step, asked]).answer).toBeUndefined();
  const failure = entry(4, {
    ...said("Partial reply"),
    stopReason: "error",
    errorMessage: "Overloaded",
  });
  expect(lastSaid([failure, step, asked]).answer).toBeUndefined();
  expect(withTurns(rowsOf(toTimelineEntries([asked, step, failure]), IDLE), false)).toMatchObject([
    { kind: "message" },
    {
      kind: "turn",
      rows: [
        { kind: "answer", text: "Checking" },
        { kind: "steps" },
        { kind: "answer", text: "Partial reply" },
      ],
    },
    { kind: "error", text: "Overloaded" },
  ]);
  expect(lastSaid([asked, progress]).answer).toBeUndefined();
  expect(lastSaid([entry(4, said("NO_REPLY")), step, asked]).answer?.text).toBe("NO_REPLY");
});

it("finds the prior non-quiet answer and what it answered when a later wake ends quietly", () => {
  const webhook = {
    id: 4,
    kind: "cloud.message",
    data: { source: "webhook" },
    model: [{ role: "user" as const, content: "All checks passed", timestamp: 4 }],
  };
  const quiet = entry(5, said("NO_REPLY"));
  const done = entry(3, said("Release is building now."));
  const items = [quiet, webhook, done, progress, asked];
  expect(previousAnswer(items, 5)).toMatchObject({
    entry: 3,
    text: "Release is building now.",
    asked: "Upgrade the library",
  });
  expect(previousAnswer([quiet, webhook], 5)).toBeUndefined();
});

it("knows an answer that the same run gave before it had nothing to add", () => {
  const webhook = { ...asked, id: 4, data: { source: "webhook" } };
  const said3 = entry(3, said("It is live."));
  const end = lastSaid([entry(5, said("NO_REPLY")), webhook, said3, asked]);
  expect(saidInRun(end, { byOwner: true }, undefined)).toBe(true);
  expect(saidInRun(end, { byOwner: false }, { through: 2 })).toBe(true);
  expect(saidInRun(end, { byOwner: false }, { through: 3 })).toBe(false);
  expect(saidInRun(end, { byOwner: false }, undefined)).toBe(false);
  const unanswered = [entry(6, said("NO_REPLY")), webhook, { ...asked, id: 4 }, said3, asked];
  expect(saidInRun(lastSaid(unanswered), { byOwner: true }, undefined)).toBe(false);
  expect(lastSaid([said3, asked]).earlier).toBeUndefined();
});

const result = (id: number, isError: boolean) => ({
  id,
  kind: "pi.tool_result",
  model: [
    {
      role: "toolResult" as const,
      toolCallId: `call-${id}`,
      toolName: "bash",
      content: [],
      isError,
      timestamp: id,
    },
  ],
});

it("tells a silence after a failed step from one with nothing left to do", () => {
  const quiet = entry(9, said("NO_REPLY"));
  expect(endedOnFailedStep([quiet, result(8, true), progress, asked], 9)).toBe(true);
  expect(endedOnFailedStep([quiet, result(8, false), result(7, true), asked], 9)).toBe(false);
  expect(endedOnFailedStep([quiet, { ...asked, id: 8 }, result(7, true)], 9)).toBe(false);
  const steps = ["Fix it", "Release it"];
  expect(leftUndone({ steps, done: 1 })).toBe(
    "Stopped after a failed step, 1 of 2 done: Release it",
  );
  expect(leftUndone({ steps, done: 2 })).toBeUndefined();
  expect(leftUndone(undefined)).toBeUndefined();
});
