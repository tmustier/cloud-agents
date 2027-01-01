import { describe, expect, it } from "vite-plus/test";
import { rowsOf, withTurns } from "../clients/pi-roam/shared/chat-model.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { IDLE } from "../src/timeline.ts";
import { answersIn } from "../web/exchange.ts";

const entry = (id: number, source: string | undefined, text: string): TimelineEntry => ({
  id,
  role: source === undefined ? "assistant" : "user",
  parts: [{ type: "text", text }],
  at: id * 1000,
  ...(source !== undefined && { source, author: "ada" }),
});
const asked = entry(1, "user", "How are the tests?");
const answer = entry(2, undefined, "They pass.");

const ofChat = (busy: boolean, ...entries: Array<TimelineEntry>) =>
  answersIn(withTurns(rowsOf(entries, IDLE), busy), busy).last;

describe("the answer a chat ends with", () => {
  it("is what the chat opens at the start of, also once the agent was woken and had nothing to say", () => {
    expect(ofChat(false, asked, answer)).toBe("2-0");
    const woken = entry(3, "schedule", "Look at the nightly run");
    expect(ofChat(false, asked, answer, woken, entry(4, undefined, "NO_REPLY"))).toBe("2-0");
    expect(ofChat(false, asked, answer, woken, entry(4, undefined, "It failed."))).toBe("4-0");
  });

  it("is the one to the reader where the agent answered another agent since", () => {
    const text = "[source=agent author=Docs requester=docs]\n\nIs main free?";
    const other = { ...entry(3, "agent", text), author: "Docs" };
    const reply = entry(4, undefined, "Yes, it is.");
    expect(ofChat(false, asked, answer, other, reply)).toBe("2-0");
    expect(ofChat(false, other, reply)).toBe("4-0");
  });

  it("is none where the reader's own message or work in progress comes last", () => {
    expect(ofChat(false, asked)).toBeUndefined();
    expect(ofChat(false, asked, answer, entry(3, "user", "And the docs?"))).toBeUndefined();
    const call: TimelineEntry = {
      id: 3,
      role: "assistant",
      parts: [{ type: "tool_call", callId: "a", name: "bash", arguments: { command: "ls" } }],
      at: 3000,
    };
    expect(ofChat(true, asked, answer, call)).toBeUndefined();
  });
});
