import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/shared/agent-row.ts";
import { countNeeding, missedIn } from "../clients/pi-roam/shared/needs-owner.ts";
import { timelineOf } from "../web/scheduled.ts";
import {
  archivedIn,
  isRowUnread,
  isWorkBelow,
  keep,
  keepsSection,
  projectsIn,
  sectionsOf,
  treesOf,
} from "../web/sections.ts";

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
const PULL = "https://github.com/ada/app/pull/41";
const WORKER = "https://dash.cloudflare.com/x/workers/services/view/api/production";
const once = (nextAt: number) => [{ id: "s", time: { once: nextAt }, message: "go", nextAt }];
const every = (nextAt: number, more: Partial<NonNullable<AgentRow["schedules"]>[number]> = {}) => [
  { id: "r", time: { everyMinutes: 30 }, message: "check", nextAt, ...more },
];
const namesOf = (agents: Array<AgentRow>, kept?: ReturnType<typeof keep>) =>
  Object.fromEntries(
    sectionsOf(agents, NOW, kept).map(({ name, nodes, resting }) => [
      name,
      [...nodes.map((node) => node.agent.id), ...resting.map((node) => `(${node.agent.id})`)],
    ]),
  );

describe("the number on the app's icon", () => {
  it("counts each family that needs its person once, pinned ones too, and none that is put off, put away or another's", () => {
    const agents = [
      agent("asks", { needsYou: "question", unread: true }),
      agent("helper", { parentId: "asks", needsYou: "approval", pendingApprovals: 1 }),
      agent("failed", { status: "failed", needsYou: "failure" }),
      agent("missed", { schedules: every(NOW - DAY) }),
      agent("kept", { pinned: true, needsYou: "question" }),
      agent("said", { unread: true }),
      agent("runs", { status: "running" }),
      agent("theirs", { access: "view", needsYou: "question" }),
      agent("away", { archivedAt: 1, needsYou: "question" }),
      agent("later", { needsYou: "question", later: { at: NOW - 1, until: NOW + DAY } }),
    ];
    expect(countNeeding(agents, NOW)).toBe(4);
    expect(countNeeding(agents, NOW + 2 * DAY)).toBeGreaterThan(4);
    expect(countNeeding([], NOW)).toBe(0);
  });
});

describe("the list's sections", () => {
  it("puts each agent where its next move is, with Pinned up top and Ready above Working, and leaves out what is scheduled or put away", () => {
    const agents = [
      agent("asks", { needsYou: "question", unread: true }),
      agent("failed", { status: "failed", needsYou: "failure", createdAt: 0 }),
      agent("missed", { schedules: every(NOW - DAY), createdAt: -1 }),
      agent("runs", { status: "running" }),
      agent("said", { unread: true, watches: [PULL] }),
      agent("waits", { watches: [PULL] }),
      agent("far", { schedules: once(NOW + 30 * DAY) }),
      agent("over", {}),
      agent("old", { updatedAt: NOW - 9 * DAY }),
      agent("keeper", { watches: [WORKER], updatedAt: NOW - 9 * DAY }),
      agent("kept", { pinned: true, needsYou: "question" }),
      agent("theirs", { access: "view" }),
      agent("away", { archivedAt: 1, needsYou: "question" }),
    ];
    const sections = sectionsOf(agents, NOW);
    expect(sections.map(({ name }) => name)).toEqual([
      "pinned",
      "needsYou",
      "ready",
      "working",
      "done",
      "shared",
    ]);
    expect(namesOf(agents)).toEqual({
      pinned: ["kept"],
      needsYou: ["asks", "failed", "missed"],
      ready: ["said"],
      working: ["runs", "waits"],
      done: ["over", "(old)"],
      shared: ["theirs"],
    });
  });

  it("keeps a standing agent in the list only while it runs, waits or missed a run", () => {
    const agents = [
      agent("quiet", { watches: [WORKER], askedAt: 10 }),
      agent("running", { status: "running", schedules: every(NOW + 1000), askedAt: 20 }),
      agent("amiss", { schedules: every(NOW - DAY), askedAt: 1 }),
      agent("archived", { watches: [WORKER], archivedAt: NOW - 10 }),
      agent("shared", { watches: [WORKER], access: "view" }),
      agent("looksAgainSoon", { updatedAt: NOW, schedules: once(NOW + 1000) }),
      agent("setYesterday", { schedules: once(NOW + 1000) }),
    ];
    expect(namesOf(agents)).toEqual({
      needsYou: ["amiss"],
      working: ["running", "looksAgainSoon"],
      shared: ["shared"],
    });
  });

  it("asks its owner about a missed standing run, leaves failed scripts and unnamed helper polls to their agents", () => {
    const failed = every(NOW + 1000, { last: { at: NOW - 1000, result: "failed" } });
    const missed = every(NOW - DAY);
    const namedMissed = every(NOW - DAY, { name: "Check fares" });
    const agents = [
      agent("resting", { schedules: failed }),
      agent("said", { schedules: failed, unread: true }),
      agent("watching", { schedules: failed, watches: [PULL] }),
      agent("stuck", { schedules: failed, needsYou: "question" }),
      agent("late", { schedules: missed, unread: true, watches: [PULL], createdAt: 0 }),
      agent("parent", { createdAt: -1 }),
      agent("helper", { parentId: "parent", schedules: namedMissed }),
      agent("pollParent", { createdAt: -2 }),
      agent("pollHelper", { parentId: "pollParent", schedules: missed }),
    ];
    expect(namesOf(agents)).toEqual({
      needsYou: ["stuck", "late", "parent"],
      ready: ["said"],
      working: ["resting", "watching", "pollParent"],
    });
    const parent = sectionsOf(agents, NOW)[0]?.nodes[2];
    expect(parent && missedIn(parent, NOW)?.agent.id).toBe("helper");
  });

  it("sorts archived agents by archivedAt descending so recently archived ones come first", () => {
    const agents = [
      agent("recent-work-archived-earlier", { updatedAt: NOW - 10, archivedAt: NOW - 1000 }),
      agent("old-work-archived-just-now", { updatedAt: NOW - 5 * DAY, archivedAt: NOW - 5 }),
    ];
    expect(namesOf(agents)).toEqual({});
    expect(archivedIn(agents).map((node) => node.agent.id)).toEqual([
      "old-work-archived-just-now",
      "recent-work-archived-earlier",
    ]);
  });

  it("keeps what is put off out of the list until its time", () => {
    const asks = { needsYou: "question", needsAt: NOW - 9 } as const;
    const agents = [
      agent("news", { later: { at: NOW - 5 }, unread: true, saidAt: NOW - 9 }),
      agent("asks", { later: { at: NOW - 5, until: NOW + DAY }, ...asks }),
      agent("far", { schedules: once(NOW + 30 * DAY) }),
      agent("soon", { later: { at: NOW - 5, until: NOW + 1 }, status: "running" }),
    ];
    expect(namesOf(agents)).toEqual({});
  });

  it("holds every live thread in the list or under Scheduled, whatever it waits for", () => {
    const states: Array<Partial<AgentRow>> = [
      {},
      { status: "running" },
      { status: "failed", needsYou: "failure" },
      { needsYou: "question" },
      { unread: true },
      { pinned: true },
      { updatedAt: NOW - 9 * DAY },
    ];
    const schedules = [
      undefined,
      once(NOW + 1000),
      once(NOW + 30 * DAY),
      once(NOW - DAY),
      every(NOW + 1000),
      every(NOW + 1000, { isPaused: true }),
      every(NOW + 1000, { name: "Fares" }),
      every(NOW + 1000, { runs: { all: 90, woke: 0 } }),
    ];
    const watches = [undefined, [PULL], [WORKER], [PULL, WORKER]];
    const laters = [undefined, { at: NOW - 5 }, { at: NOW - 5, until: NOW + DAY }];
    const lost = states.flatMap((state) =>
      schedules.flatMap((rows) =>
        watches.flatMap((urls) =>
          laters.flatMap((later) => {
            const more = {
              ...state,
              ...(rows && { schedules: rows }),
              ...(urls && { watches: urls }),
              ...(later && { later }),
            };
            const families = [
              [agent("a", more)],
              [agent("a"), agent("helper", { ...more, parentId: "a" })],
            ];
            return families.filter(
              (family) =>
                sectionsOf(family, NOW).length === 0 && timelineOf(family, NOW).length === 0,
            );
          }),
        ),
      ),
    );
    expect(lost).toEqual([]);
  });

  it("brings it back when its time comes, until it is looked at", () => {
    const later = { at: NOW - 5, until: NOW - 1 };
    expect(namesOf([agent("a", { later })])).toEqual({ ready: ["a"] });
    expect(namesOf([agent("a", { later, needsYou: "question" })])).toEqual({ needsYou: ["a"] });
    expect(namesOf([agent("a", { later, seenAt: NOW })])).toEqual({ done: ["a"] });
  });

  it("brings it back sooner when it or a helper asks something new, or its owner writes to it", () => {
    const put = agent("a", { later: { at: NOW - 5, until: NOW + DAY }, saidAt: NOW });
    const helper = { parentId: "a", needsYou: "question" } as const;
    expect(namesOf([put])).toEqual({});
    expect(namesOf([{ ...put, askedAt: NOW }])).toEqual({ done: ["a"] });
    expect(namesOf([put, agent("b", { ...helper, needsAt: NOW - 9 })])).toEqual({});
    expect(namesOf([put, agent("b", { ...helper, needsAt: NOW })])).toEqual({ needsYou: ["a"] });
    expect(namesOf([{ ...put, later: { at: NOW - 5 }, unread: true }])).toEqual({ ready: ["a"] });
  });

  it("goes by a whole family: a parent whose helper asks needs you", () => {
    const agents = [
      agent("parent", { status: "running" }),
      agent("helper", { parentId: "parent", needsYou: "question" }),
    ];
    expect(namesOf(agents)).toEqual({ needsYou: ["parent"] });
  });

  it("leaves the open agent where it was as it is read, unless it asks or starts working", () => {
    const unread = agent("a", { unread: true });
    const keptReady = keep([unread], "a");
    expect(namesOf([agent("a")], keptReady)).toEqual({ ready: ["a"] });
    expect(namesOf([agent("a", { watches: [WORKER] })], keptReady)).toEqual({ ready: ["a"] });
    expect(namesOf([agent("a", { needsYou: "question" })], keptReady)).toEqual({ needsYou: ["a"] });
    expect(namesOf([agent("a", { status: "running" })], keptReady)).toEqual({ working: ["a"] });

    const done = agent("b");
    const keptDone = keep([done], "b");
    expect(namesOf([agent("b", { status: "running" })], keptDone)).toEqual({ working: ["b"] });

    const asking = agent("c", { needsYou: "question" });
    const keptAsking = keep([asking], "c");
    expect(namesOf([agent("c", { status: "running" })], keptAsking)).toEqual({ working: ["c"] });

    const working = agent("d", { status: "running" });
    const keptWorking = keep([working], "d");
    expect(namesOf([agent("d")], keptWorking)).toEqual({ working: ["d"] });
    expect(namesOf([agent("d", { unread: true })], keptWorking)).toEqual({ working: ["d"] });
    expect(namesOf([agent("d", { needsYou: "question" })], keptWorking)).toEqual({
      needsYou: ["d"],
    });

    expect(keepsSection(keptReady, "a", "done")).toBe(true);
    expect(keepsSection(keptReady, "a", undefined)).toBe(true);
    expect(keepsSection(keptReady, "a", "working")).toBe(false);
    expect(keepsSection(keptAsking, "c", "working")).toBe(false);
  });

  it("leaves what was opened in Ready once read, unless it was put away, put off, decided on or goes on", () => {
    const opened = new Set(["a"]);
    const sectionOf = (more: Partial<AgentRow>) =>
      sectionsOf([agent("a", more), agent("b")], NOW, undefined, undefined, opened).find(
        ({ nodes }) => nodes.some((node) => node.agent.id === "a"),
      )?.name;
    expect(sectionOf({})).toBe("ready");
    expect(sectionOf({ watches: [WORKER] })).toBe("ready");
    expect(sectionOf({ status: "running" })).toBe("working");
    expect(sectionOf({ watches: [PULL] })).toBe("working");
    expect(sectionOf({ needsYou: "question" })).toBe("needsYou");
    expect(sectionOf({ pinned: true })).toBe("pinned");
    expect(sectionOf({ status: "waiting_approval" })).toBe("done");
    expect(sectionOf({ archivedAt: NOW })).toBeUndefined();
    expect(sectionOf({ later: { at: NOW, until: NOW + DAY } })).toBeUndefined();
  });

  it("puts pinned families in the order their owner gave them, by the head first, and unplaced ones above", () => {
    const agents = [
      agent("second", { pinned: true, pinOrder: 2, askedAt: 9 }),
      agent("first", { pinned: true, pinOrder: 1, askedAt: 1 }),
      agent("head", { pinOrder: 0 }),
      agent("child", { parentId: "head", pinned: true, pinOrder: 5 }),
      agent("loose", { pinned: true, askedAt: 3 }),
      agent("looser", { pinned: true, askedAt: 4 }),
    ];
    expect(namesOf(agents)["pinned"]).toEqual(["looser", "loose", "head", "first", "second"]);
  });

  it("counts the same rows for the list and Settings, even when a parent is archived", () => {
    const project = { id: "1", name: "app" };
    const agents = [
      agent("pinned", { project, pinned: true }),
      agent("child", { project, parentId: "pinned" }),
      agent("old", { project, archivedAt: 1 }),
      agent("live", { project, parentId: "old" }),
      agent("quiet", { project, watches: [WORKER] }),
      agent("shared", { project, access: "view" }),
    ];
    expect(projectsIn(sectionsOf(agents, NOW))).toEqual([{ ...project, count: 2 }]);
  });

  it("names the projects its agents are in, the last one written to first", () => {
    const app = { id: "1", name: "app" };
    const site = { id: "2", name: "site" };
    const agents = [
      agent("a", { project: app, askedAt: 5 }),
      agent("b", { project: site, askedAt: 9 }),
      agent("c", { project: app, askedAt: 1 }),
      agent("d", { askedAt: 0 }),
      agent("e", { project: { id: "3", name: "gone" }, archivedAt: 1 }),
    ];
    expect(projectsIn(sectionsOf(agents, NOW)).map(({ name, count }) => [name, count])).toEqual([
      ["site", 1],
      ["app", 2],
      ["No project", 1],
    ]);
  });
});

it("keeps archived children out of the live family and preserves their own tree", () => {
  const trees = treesOf([
    agent("head"),
    agent("child", { parentId: "head", archivedAt: NOW }),
    agent("grandchild", { parentId: "child", archivedAt: NOW }),
  ]);
  expect(
    trees.map((node) => [node.agent.id, node.children.map((child) => child.agent.id)]),
  ).toEqual([
    ["head", []],
    ["child", ["grandchild"]],
  ]);
});

describe("list snapshots", () => {
  it("reuses the families outside the path of a change, including the archive", () => {
    const root = agent("root");
    const child = agent("child", { parentId: root.id });
    const sibling = agent("sibling", { parentId: root.id });
    const other = agent("other");
    const away = agent("away", { archivedAt: 1 });
    const rows = [root, child, sibling, other, away];
    const before = treesOf(rows);
    const after = treesOf([root, { ...child, updatedAt: NOW }, sibling, other, away]);
    expect(after[0]).not.toBe(before[0]);
    expect(after[0]?.children[0]).not.toBe(before[0]?.children[0]);
    expect(after[0]?.children[1]).toBe(before[0]?.children[1]);
    expect(after[1]).toBe(before[1]);
    expect(after[2]).toBe(before[2]);
    expect(archivedIn(rows)[0]).toBe(before[2]);
    expect(treesOf([root, sibling])[0]?.children).toEqual([before[0]?.children[1]]);
    expect(treesOf(rows)[0]).toBe(before[0]);
  });
});

const isHeadUnread = (agents: Array<AgentRow>) => {
  const [node] = treesOf(agents);
  if (node === undefined) {
    throw new Error("expected a head node");
  }
  return isRowUnread(node, NOW);
};

describe("row unread bolding", () => {
  it("unbolds an unread parent while a child is still working or retrying, and bolds again once done or needing the owner", () => {
    expect(isHeadUnread([agent("alone", { unread: true })])).toBe(true);
    expect(isHeadUnread([agent("read")])).toBe(false);
    expect(
      isHeadUnread([
        agent("parent", { unread: true }),
        agent("child", { parentId: "parent", status: "running" }),
      ]),
    ).toBe(false);
    expect(
      isHeadUnread([
        agent("parent", { unread: true, pinned: true }),
        agent("child", { parentId: "parent", status: "running" }),
      ]),
    ).toBe(false);
    expect(
      isHeadUnread([
        agent("parent", { unread: true }),
        agent("child", {
          parentId: "parent",
          status: "running",
          retry: { at: NOW + 1000, why: "rate limit" },
        }),
      ]),
    ).toBe(false);
    expect(
      isHeadUnread([
        agent("parent", { unread: true }),
        agent("child", { parentId: "parent", status: "idle" }),
      ]),
    ).toBe(true);
    expect(
      isHeadUnread([
        agent("parent", { unread: true, needsYou: "question" }),
        agent("child", { parentId: "parent", status: "running" }),
      ]),
    ).toBe(true);
    expect(
      isHeadUnread([
        agent("parent", { unread: true }),
        agent("child", { parentId: "parent", status: "running", needsYou: "approval" }),
      ]),
    ).toBe(true);
    expect(isHeadUnread([agent("back", { later: { at: NOW - 5, until: NOW - 1 } })])).toBe(true);
  });
});

const isBelow = (parent: Partial<AgentRow>, child: Partial<AgentRow>) =>
  treesOf([agent("parent", parent), agent("child", { parentId: "parent", ...child })]).map(
    isWorkBelow,
  );

describe("work below", () => {
  const retry = { at: NOW + 1000, why: "rate limit" };

  it("is only that of agents an idle one started", () => {
    expect(isBelow({}, { status: "running" })).toEqual([true]);
    expect(isBelow({ unread: true }, { status: "running" })).toEqual([true]);
    expect(isBelow({}, { status: "running", retry })).toEqual([true]);
    expect(isBelow({ status: "running" }, { status: "running" })).toEqual([false]);
    expect(isBelow({ status: "running" }, {})).toEqual([false]);
    expect(isBelow({}, {})).toEqual([false]);
  });

  it("leaves a request or a failure in the family to its own mark", () => {
    expect(isBelow({ needsYou: "question" }, { status: "running" })).toEqual([false]);
    expect(isBelow({ needsYou: "failure" }, { status: "running" })).toEqual([false]);
  });
});
