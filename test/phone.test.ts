import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Row } from "../clients/pi-roam/chat-model.ts";
import { figureLine } from "../web/figure-text.ts";
import { claimWarmStream, forgetAll, keep, kept, warmStream } from "../web/kept.ts";
import { withNews } from "../web/news.ts";
import { startedWords } from "../web/started.ts";
import { hasArrived } from "../web/sending.ts";
import { IDLE } from "../src/timeline.ts";

const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: "",
  model: "anthropic/claude-opus-5-5",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: 0,
  updatedAt: 0,
  ...more,
});

const message = (entry: number, text: string): Row => ({
  kind: "message",
  key: String(entry),
  text,
  from: undefined,
  at: 0,
  entry,
  files: [],
  images: 0,
});

describe("the agent to turn to next", () => {
  it("is one that waits for the person before one that is only unread, last active first", () => {
    const agents = [
      agent("read"),
      agent("unread", { unread: true, updatedAt: 9 }),
      agent("asks", { needsYou: "question", updatedAt: 1 }),
      agent("failed", { needsYou: "failure", updatedAt: 2 }),
      agent("archived", { unread: true, archivedAt: 5 }),
      agent("here", { needsYou: "approval", updatedAt: 8 }),
    ];
    expect(withNews(agents, "here").map(({ id }) => id)).toEqual(["failed", "asks", "unread"]);
  });
});

describe("a message on its way", () => {
  const one = { key: "k", text: "Yes", since: 4 };

  it("shows until the chat has it, as a newer message or among those queued", () => {
    expect(hasArrived(one, [message(4, "Yes")], [])).toBe(false);
    expect(hasArrived(one, [message(4, "Yes"), message(5, "No")], [])).toBe(false);
    expect(hasArrived(one, [message(5, "Yes")], [])).toBe(true);
    expect(hasArrived(one, [message(5, "Yes\n\n\u{1F5BC}")], [])).toBe(true);
    expect(hasArrived(one, [], [{ id: 1, text: "Yes", steer: false }])).toBe(true);
  });

  it("is the queued message under its routing line", () => {
    const text = "[source=user author=ada requester=ada]\n\nYes";
    expect(hasArrived(one, [], [{ id: 1, text, steer: true }])).toBe(true);
  });
});

describe("the line under an agent's name", () => {
  it("gives the context and the cost, then the model briefly", () => {
    const measures = { context: 477_300, size: 1_000_000, cached: 0.9, spent: 12.23 };
    expect(figureLine("Claude Opus 5.6", "medium", measures)).toBe(
      "477.3K/1M · $12.23 · Opus 5.6 med",
    );
    expect(
      figureLine("GPT 5", "off", { context: undefined, size: undefined, cached: 0, spent: 0 }),
    ).toBe("– · $0.00 · GPT 5");
  });
});

describe("chats kept for another visit", () => {
  it("are the 30 opened last", () => {
    const chat = { timeline: { entries: [], live: IDLE }, known: { entries: [] } };
    for (let index = 0; index <= 30; index++) {
      keep(`a${index}`, chat);
    }
    expect(kept("a0")).toBeUndefined();
    expect(kept("a1")).toEqual(chat);
    keep("a1", chat);
    keep("a31", chat);
    expect(kept("a1")).toEqual(chat);
    expect(kept("a2")).toBeUndefined();
  });

  it("are without what was being written and run then", () => {
    const live = {
      ...IDLE,
      busy: true,
      model: "anthropic/claude-opus-5-5",
      partial: [{ type: "text" as const, text: "Half an ans" }],
      queued: [{ id: 1, text: "next", steer: false }],
    };
    keep("b", { timeline: { entries: [], live }, known: { entries: [] } });
    expect(kept("b")?.timeline.live).toEqual({
      ...IDLE,
      busy: true,
      model: "anthropic/claude-opus-5-5",
    });
  });

  it("hands off a stream warmed on touch-down and aborts superseded ones", () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => new Promise(() => {});
    try {
      warmStream("w1");
      const first = claimWarmStream("w1");
      expect(first?.id).toBe("w1");
      expect(claimWarmStream("w1")).toBeUndefined();
      first?.controller.abort();

      warmStream("w2");
      warmStream("w3");
      expect(claimWarmStream("w2")).toBeUndefined();
      const third = claimWarmStream("w3");
      expect(third?.id).toBe("w3");
      third?.controller.abort();

      warmStream("w4");
      forgetAll();
      expect(claimWarmStream("w4")).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("the line for the agents one started", () => {
  it("counts them, those at work and those that wait for the person", () => {
    expect(startedWords([agent("a")])).toBe("1 agent");
    expect(
      startedWords([
        agent("a", { status: "running" }),
        agent("b", { needsYou: "question" }),
        agent("c"),
      ]),
    ).toBe("3 agents · 1 working · 1 asks you");
  });
});
