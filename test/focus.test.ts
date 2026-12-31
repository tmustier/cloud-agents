import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { countNeeding } from "../clients/pi-roam/shared/needs-owner.ts";
import type { Approval } from "../web/api.ts";
import { cardOf, focusOf, sinceOf } from "../web/focus.ts";
import type { Item } from "../web/focus.ts";
import { arriveAt, lastPlace, placeAt, placePath } from "../web/places.ts";
import { sectionsOf } from "../web/sections.ts";

const DAY = 24 * 3_600_000;
const NOW = 100 * DAY;
const agent = (id: string, more: Partial<AgentRow> = {}): AgentRow => ({
  id,
  name: id,
  task: id,
  model: "m",
  status: "idle",
  pendingApprovals: 0,
  usageCost: 0,
  createdAt: NOW - DAY,
  updatedAt: NOW - DAY,
  ...more,
});
const cards = (agents: ReadonlyArray<AgentRow>, approvals: ReadonlyArray<Approval> = []) =>
  focusOf(sectionsOf(agents, NOW), approvals, NOW).map(
    ({ kind, agent: one }) => `${one.id} ${kind}`,
  );
const look = ({ key, agent: { id } }: Item) => ({ key, agentId: id });
const ask = (...ids: ReadonlyArray<string>) => ({
  needsYou: "question" as const,
  asks: ids.map((id) => ({ id, question: `${id}?`, options: [] })),
});
const keyOf = (one: AgentRow) => focusOf(sectionsOf([one], NOW), [], NOW)[0]?.key;

describe("Focus", () => {
  it("shows what waits for its owner before what came of the rest, and nothing else", () => {
    const missed = [{ id: "s", time: { everyMinutes: 60 }, message: "go", nextAt: NOW - DAY }];
    expect(
      cards([
        agent("news", { unread: true }),
        agent("runs", { status: "running" }),
        agent("over"),
        agent("said", { needsYou: "question", createdAt: 5 }),
        agent("asks", {
          needsYou: "question",
          asks: [{ id: "q", question: "Merge?", options: [] }],
          createdAt: 4,
        }),
        agent("broke", { status: "failed", needsYou: "failure", createdAt: 3 }),
        agent("late", { schedules: missed, createdAt: 2 }),
        agent("putOff", { needsYou: "question", needsAt: 1, later: { at: NOW - 5 } }),
        agent("theirs", { access: "view", unread: true }),
      ]),
    ).toEqual(["said said", "asks questions", "broke failure", "late missed", "news result"]);
  });

  it("dates news by when it was said, not by an approval or a quiet check around it", () => {
    const ages = (one: AgentRow) => focusOf(sectionsOf([one], NOW), [], NOW).map(sinceOf);
    const times = { needsAt: NOW - 60, saidAt: NOW - 30, updatedAt: NOW - 1 };
    expect(ages(agent("a", { ...times, unread: true }))).toEqual([NOW - 30]);
    expect(ages(agent("a", { ...times, unread: true, needsYou: "question" }))).toEqual([NOW - 30]);
    expect(ages(agent("a", { ...times, ...ask("q") }))).toEqual([NOW - 60]);
  });

  it("names the helper that asks, and counts a thread that asks once", () => {
    expect(
      cards([
        agent("head", { pinned: true, unread: true }),
        agent("helper", { parentId: "head", needsYou: "question" }),
      ]),
    ).toEqual(["helper said"]);
  });

  it("keeps a helper's unnamed internal polling check out of Focus, while showing named ones", () => {
    const poll = [{ id: "p", time: { everyMinutes: 2 }, message: "poll", nextAt: NOW - DAY }];
    const named = [
      {
        id: "n",
        name: "Daily check",
        time: { everyMinutes: 60 },
        message: "go",
        nextAt: NOW - DAY,
      },
    ];
    expect(
      cards([
        agent("p1"),
        agent("h1", { parentId: "p1", schedules: poll }),
        agent("p2"),
        agent("h2", { parentId: "p2", schedules: named }),
      ]),
    ).toEqual(["h2 missed"]);
  });

  it("gives new questions and failures distinct card keys", () => {
    expect(
      keyOf(
        agent("a", {
          needsYou: "question",
          asks: [{ id: "q1", question: "Sign in?", options: [] }],
        }),
      ),
    ).not.toBe(
      keyOf(
        agent("a", {
          needsYou: "question",
          asks: [{ id: "q2", question: "Sign in again?", options: [] }],
        }),
      ),
    );
    expect(keyOf(agent("a", { status: "failed", needsYou: "failure", needsAt: 1 }))).not.toBe(
      keyOf(agent("a", { status: "failed", needsYou: "failure", needsAt: 2 })),
    );
  });

  it("leaves out what was pinned for later, until it has something new or is unpinned", () => {
    const aside = agent("aside", {
      ...ask("a"),
      needsAt: NOW - 9,
      unread: true,
      pinned: true,
      later: { at: NOW - 5, pin: true },
    });
    const places = (one: AgentRow) => sectionsOf([one], NOW).map(({ name }) => name);
    expect(cards([aside])).toEqual([]);
    expect(places(aside)).toEqual(["pinned"]);
    expect(countNeeding([aside], NOW)).toBe(0);
    expect(focusOf(sectionsOf([aside], NOW), [], NOW, "aside asks a")).toEqual([]);
    for (const news of [{ needsAt: NOW - 1 }, { saidAt: NOW - 1 }, { askedAt: NOW - 1 }]) {
      expect(cards([{ ...aside, ...news }])).toEqual(["aside questions"]);
    }
    const unpinned = { ...aside, pinned: false };
    expect(cards([unpinned])).toEqual(["aside questions"]);
    expect(places(unpinned)).toEqual(["needsYou"]);
  });
});

describe("the card on screen", () => {
  const NONE: ReadonlySet<string> = new Set();
  const itemsOf = (agents: ReadonlyArray<AgentRow>, looked?: string) =>
    focusOf(sectionsOf(agents, NOW), [], NOW, looked);
  const urgent = agent("urgent", { ...ask("now"), askedAt: NOW });
  /** Which card shows for `after` when that of agent "a" showed for `before`, as something urgent arrives. */
  const shows = (before: AgentRow, after: AgentRow) => {
    const card = itemsOf([before]).find((one) => one.agent.id === "a");
    if (card === undefined) {
      throw new Error("No card to look at");
    }
    const found = cardOf(itemsOf([after, urgent], card.key), look(card), undefined, NONE);
    return found && `${found.agent.id} ${found.kind}`;
  };

  it("stays with its agent when that says more, asks something else or has one of its questions answered", () => {
    const read = { unread: true, saidThrough: 3 };
    expect(shows(agent("a", read), agent("a", read))).toBe("a result");
    expect(shows(agent("a", read), agent("a", { ...read, saidThrough: 5 }))).toBe("a result");
    expect(shows(agent("a", read), agent("a", { ...read, seenAt: 9 }))).toBe("a result");
    expect(shows(agent("a", read), agent("a", { ...read, ...ask("q") }))).toBe("a questions");
    expect(shows(agent("a", ask("q", "r")), agent("a", ask("r")))).toBe("a questions");
  });

  it("keeps a result while its agent goes on, but not once it was read, answered, put off or put away", () => {
    const read = { unread: true, saidThrough: 3 };
    expect(shows(agent("a", read), agent("a", { ...read, status: "running" }))).toBe("a result");
    for (const gone of [
      { saidThrough: 3, seenAt: NOW },
      { status: "running" as const, saidThrough: 3, askedAt: NOW },
      { ...read, archivedAt: NOW },
      { ...read, later: { at: NOW, until: NOW + DAY } },
    ]) {
      expect(shows(agent("a", read), agent("a", gone))).toBe("urgent questions");
    }
  });

  it("goes back to a card that was taken back, and past those already looked at", () => {
    const items = itemsOf([urgent, agent("a", ask("q")), agent("b", ask("r"))]);
    const [first, second, third] = items;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Expected three cards");
    }
    expect(cardOf(items, look(third), second.key, NONE)).toBe(second);
    const gone = { key: "gone", agentId: "gone" };
    expect(cardOf(items, gone, undefined, NONE)).toBe(first);
    expect(cardOf(items, gone, undefined, new Set([first.key]))).toBe(second);
    expect(cardOf([], gone, undefined, NONE)).toBeUndefined();
  });
});

describe("places", () => {
  it("knows its paths, the old one of Scheduled too, and goes back to the last one", () => {
    expect(["/", "/focus", "/standing", "/archive", "/a/x"].map(placeAt)).toEqual([
      "threads",
      "focus",
      "scheduled",
      "archive",
      undefined,
    ]);
    arriveAt("/scheduled");
    arriveAt("/a/x");
    expect(lastPlace()).toBe("scheduled");
    expect(placePath()).toBe("/scheduled");
  });
});
