import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { figureLine } from "../web/figure-text.ts";
import { api } from "../web/api.ts";
import { chatsAhead } from "../web/chats-ahead.ts";
import {
  claimWarmStream,
  endOf,
  fetchAhead,
  keep,
  kept,
  setPlace,
  warmStream,
} from "../web/kept.ts";
import { withNews } from "../web/news.ts";
import { byKind, childOrder, startedWords } from "../web/started.ts";
import { afterSends, sendInOrder, stopNow } from "../web/sending.ts";
import { IDLE } from "../src/timeline.ts";

vi.stubGlobal("localStorage", { length: 0 });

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
  it("sends Stop before a slow earlier message answers, then checks that message, not the next", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const events: Array<string> = [];
    const sending = sendInOrder("chat", { key: "before", text: "Before" }, () => promise);
    const stopping = stopNow(
      "chat",
      async () => {
        events.push("stop");
      },
      async (keys) => {
        events.push(...keys);
      },
    );
    expect(events).toEqual(["stop"]);
    const after = sendInOrder("chat", { key: "after", text: "After" }, async () => {});
    resolve();
    await Promise.all([sending, stopping, after]);
    expect(events).toEqual(["stop", "before"]);
  });

  it("holds the next send until the check for late work has completed", async () => {
    const earlier = Promise.withResolvers<void>();
    const checking = Promise.withResolvers<void>();
    const checked = Promise.withResolvers<void>();
    const events: Array<string> = [];
    const before = sendInOrder("here", { key: "before", text: "Earlier" }, () => earlier.promise);
    const stopped = stopNow(
      "here",
      async () => {},
      async () => {
        checking.resolve();
        await checked.promise;
        events.push("checked");
      },
    );
    const after = sendInOrder("here", { key: "after", text: "Next" }, async () => {
      events.push("next");
    });
    earlier.resolve();
    await checking.promise;
    checked.resolve();
    await Promise.all([before, after, stopped]);
    expect(events).toEqual(["checked", "next"]);
  });

  it("keeps the first send ahead of the next one even when Stop fails", async () => {
    const events: Array<string> = [];
    const earlier = Promise.withResolvers<void>();
    const before = sendInOrder("elsewhere", { key: "before", text: "First" }, async () => {
      await earlier.promise;
      events.push("first");
    });
    await expect(
      stopNow(
        "elsewhere",
        async () => {
          throw new Error("offline");
        },
        async () => {},
      ),
    ).rejects.toThrow("offline");
    const after = sendInOrder("elsewhere", { key: "after", text: "Next" }, async () => {
      events.push("next");
    });
    earlier.resolve();
    await Promise.all([before, after]);
    expect(events).toEqual(["first", "next"]);
  });

  it("orders sends and stopping by agent across visits, even when a send fails", async () => {
    const events: Array<string> = [];
    const first = sendInOrder("a", { key: "1", text: "yes" }, async () => {
      events.push("first");
      throw new Error("offline");
    });
    const second = sendInOrder("a", { key: "2", text: "yes" }, async () => {
      events.push("second");
    });
    await afterSends("a");
    events.push("stop");
    await expect(first).rejects.toThrow("offline");
    await second;
    expect(events).toEqual(["first", "second", "stop"]);
  });
});

describe("the line under an agent's name", () => {
  it("gives the context, then the model briefly", () => {
    const measures = { context: 477_300, size: 1_000_000 };
    expect(figureLine("Claude Opus 5.6", "medium", measures)).toBe("477.3K/1M · Opus 5.6 med");
    expect(figureLine("GPT 5", "off", { context: undefined, size: undefined })).toBe("– · GPT 5");
  });
});

describe("chats kept for another visit", () => {
  it("are the 40 opened last", () => {
    const chat = { timeline: { entries: [], live: IDLE }, known: { entries: [] } };
    for (let index = 0; index <= 40; index++) {
      keep(`a${index}`, chat);
    }
    expect(kept("a0")).toBeUndefined();
    expect(kept("a1")).toEqual(chat);
    keep("a1", chat);
    keep("a41", chat);
    expect(kept("a1")).toEqual(chat);
    expect(kept("a2")).toBeUndefined();
  });

  it("keep the same partial answer, running tool output and queue that were on screen", () => {
    const live = {
      ...IDLE,
      busy: true,
      model: "anthropic/claude-opus-5-5",
      partial: [{ type: "text" as const, text: "Half an ans" }],
      tools: [
        { callId: "step", name: "bash", status: "running" as const, output: "first test passed" },
      ],
      queued: [{ id: 1, text: "next", steer: false }],
    };
    keep("b", { timeline: { entries: [], live }, known: { entries: [] } });
    expect(kept("b")?.timeline.live).toEqual(live);
  });

  it("hands off a stream warmed on touch-down and aborts superseded ones", async () => {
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

      // Signing out ends a page for good, so it has one of its own here.
      vi.resetModules();
      const page = await import("../web/kept.ts");
      page.warmStream("w4");
      page.forgetAll();
      expect(page.claimWarmStream("w4")).toBeUndefined();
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

  const landed = [{ repo: "ada/site", branch: "main", stage: "merged" as const, over: true }];
  const all = [
    agent("oldest", { updatedAt: 1 }),
    agent("landed", { updatedAt: 2, landings: landed }),
    agent("newest", { updatedAt: 9 }),
    agent("busy", { status: "running", createdAt: 1, updatedAt: 8 }),
    agent("just started", { status: "running", createdAt: 3, updatedAt: 3 }),
    agent("asks", { needsYou: "question", updatedAt: 1 }),
  ];

  it("lists what is over the newest first, landed or not, and those at work by their start", () => {
    const nodes = all.map((one) => ({ agent: one, children: [] }));
    expect(nodes.toSorted(childOrder).map((node) => node.agent.id)).toEqual([
      "asks",
      "just started",
      "busy",
      "newest",
      "landed",
      "oldest",
    ]);
  });

  it("puts each agent under what it is up to itself, not those it started", () => {
    const kinds = byKind([...all, agent("child", { parentId: "asks", status: "running" })], 10);
    expect(
      Object.fromEntries([...kinds].map(([kind, nodes]) => [kind, nodes.map((n) => n.agent.id)])),
    ).toEqual({
      needsYou: ["asks"],
      working: ["just started", "busy", "child"],
      finished: ["newest", "landed", "oldest"],
    });
  });
});

const entry = (id: number, characters: number) => ({
  id,
  role: "assistant" as const,
  parts: [{ type: "text" as const, text: "x".repeat(characters) }],
});

describe("chats that are ready before they are opened", () => {
  it("keeps the end of a long chat on the device, and where the rest can be read from", () => {
    const entries = [entry(1, 60_000), entry(2, 60_000), entry(5, 30_000)];
    expect(endOf({ entries, earlier: undefined })).toEqual({
      entries: entries.slice(1),
      earlier: 1,
    });
    expect(endOf({ entries: entries.slice(1), earlier: 1 })).toEqual({
      entries: entries.slice(1),
      earlier: 1,
    });
  });

  it("leaves room on the device for the whole unfinished answer and tool output", () => {
    const entries = [entry(1, 60_000), entry(2, 20_000)];
    expect(endOf({ entries }, 40_000)).toEqual({ entries: entries.slice(1), earlier: 1 });
  });

  it("returns to the same row until a new entry arrives", () => {
    const entries = [entry(1, 5), entry(2, 5)];
    const chat = { timeline: { entries, live: IDLE }, known: { entries } };
    keep("reading", chat);
    setPlace("reading", { row: "m1", top: -10 });
    keep("reading", { timeline: chat.timeline, known: { entries } });
    expect(kept("reading")?.place).toEqual({ row: "m1", top: -10, through: 2 });
    const more = [...entries, entry(3, 5)];
    keep("reading", { timeline: { entries: more, live: IDLE }, known: { entries: more } });
    expect(kept("reading")?.place).toBeUndefined();
  });

  it("does not put a late snapshot in place of newer work from the stream", async () => {
    const original = globalThis.fetch;
    const reply = Promise.withResolvers<Response>();
    globalThis.fetch = () => reply.promise;
    try {
      const loading = fetchAhead("arriving");
      const entries = [entry(1, 5), entry(2, 5)];
      const current = { timeline: { entries, live: IDLE }, known: { entries } };
      keep("arriving", current);
      reply.resolve(Response.json({ type: "snapshot", entries: entries.slice(0, 1), live: IDLE }));
      await loading;
      expect(kept("arriving")).toEqual(current);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("fetches the likeliest next ones first, then those on screen, and one at work only once", () => {
    const likely = [1, 2, 3, 4, 5, 6].map((at) =>
      agent(`asks-${at}`, { needsYou: "question", updatedAt: 10 - at }),
    );
    const agents = [
      agent("open", { unread: true, updatedAt: 99 }),
      agent("quiet", { updatedAt: 3 }),
      agent("working", { status: "running", updatedAt: 4 }),
      agent("below", { updatedAt: 5 }),
      ...likely,
    ];
    expect(chatsAhead(agents, "open", ["open", "asks-1", "working", "quiet"])).toEqual([
      ...likely.map(({ id, updatedAt }) => ({ id, updatedAt, isPersisted: true })),
      { id: "working", updatedAt: undefined, isPersisted: false },
      { id: "quiet", updatedAt: 3, isPersisted: false },
    ]);
  });

  it("does not re-fetch a working agent among the likeliest six at each tool step", async () => {
    const id = "working-likely-unique";
    const snapshot = vi.spyOn(api, "snapshot").mockResolvedValue({
      type: "snapshot",
      entries: [],
      live: IDLE,
    });
    try {
      const fetchAll = async (agents: ReadonlyArray<AgentRow>) => {
        for (const wanted of chatsAhead(agents, undefined, [id])) {
          await fetchAhead(wanted.id, wanted.updatedAt, wanted.isPersisted);
        }
      };

      await fetchAll([agent(id, { status: "running", askedAt: 100, updatedAt: 101 })]);
      await fetchAll([agent(id, { status: "running", askedAt: 100, updatedAt: 102 })]);
      await fetchAll([agent(id, { status: "running", askedAt: 100, updatedAt: 103 })]);
      expect(snapshot).toHaveBeenCalledTimes(1);

      await fetchAll([agent(id, { status: "running", askedAt: 200, updatedAt: 201 })]);
      expect(snapshot).toHaveBeenCalledTimes(2);

      await fetchAll([agent(id, { status: "idle", askedAt: 200, updatedAt: 205 })]);
      expect(snapshot).toHaveBeenCalledTimes(3);
    } finally {
      snapshot.mockRestore();
    }
  });
});
