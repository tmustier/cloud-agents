import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import { keep, projectsIn, sectionsOf } from "../web/sections.ts";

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
const namesOf = (agents: Array<AgentRow>, kept?: ReturnType<typeof keep>) =>
  Object.fromEntries(
    sectionsOf(agents, NOW, kept).map(({ name, nodes, resting }) => [
      name,
      [...nodes.map((node) => node.agent.id), ...resting.map((node) => `(${node.agent.id})`)],
    ]),
  );

describe("the list's sections", () => {
  it("puts each agent where its next move is", () => {
    const agents = [
      agent("asks", { needsYou: "question", unread: true, pinned: true }),
      agent("failed", { status: "failed", needsYou: "failure", createdAt: 0 }),
      agent("runs", { status: "running" }),
      agent("said", { unread: true, watches: [PULL] }),
      agent("waits", { watches: [PULL] }),
      agent("far", { schedules: once(NOW + 30 * DAY) }),
      agent("over", {}),
      agent("old", { updatedAt: NOW - 9 * DAY }),
      agent("keeper", { watches: [WORKER], updatedAt: NOW - 9 * DAY }),
      agent("kept", { pinned: true }),
      agent("theirs", { access: "view" }),
      agent("away", { archivedAt: 1, needsYou: "question" }),
    ];
    expect(namesOf(agents)).toEqual({
      needsYou: ["asks", "failed"],
      pinned: ["kept"],
      working: ["runs"],
      new: ["said"],
      waiting: ["waits", "(far)"],
      done: ["over", "(old)"],
      standing: ["keeper"],
      shared: ["theirs"],
      archived: ["away"],
    });
  });

  it("goes by a whole family: a parent whose helper asks needs you", () => {
    const agents = [
      agent("parent", { status: "running" }),
      agent("helper", { parentId: "parent", needsYou: "question" }),
    ];
    expect(namesOf(agents)).toEqual({ needsYou: ["parent"] });
  });

  it("leaves the open agent where it was as it is read, unless it asks", () => {
    const unread = agent("a", { unread: true });
    const kept = keep([unread], "a");
    expect(namesOf([agent("a")], kept)).toEqual({ new: ["a"] });
    expect(namesOf([agent("a", { needsYou: "question" })], kept)).toEqual({ needsYou: ["a"] });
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
