import { expect, it } from "vite-plus/test";
import { quietFamilies } from "../src/quiet.ts";

const DAY = 24 * 3_600_000;
const NOW = 100 * DAY;
type Agent = Parameters<typeof quietFamilies>[0][number];
const agent = (id: string, daysAgo: number, more: Partial<Agent> = {}): Agent => ({
  id,
  status: "idle",
  pendingApprovals: 0,
  updatedAt: NOW - daysAgo * DAY,
  ...more,
});

it("archives what has been at rest and unlooked at for more than two days", () => {
  expect(
    quietFamilies(
      [
        agent("old", 3),
        agent("recent", 2),
        agent("looked", 30, { seenAt: NOW - DAY }),
        agent("failed", 8, { status: "failed" }),
      ],
      NOW,
    ).map(({ id }) => id),
  ).toEqual(["old", "failed"]);
});

it("keeps what is unread, pinned, at work, waiting for something or not as far as it can get", () => {
  const landing = { repo: "ada/app", branch: "fix", stage: "open", over: false } as const;
  expect(
    quietFamilies(
      [
        agent("unread", 8, { unread: true }),
        agent("pinned", 8, { pinned: true }),
        agent("running", 8, { status: "running" }),
        agent("approval", 8, { pendingApprovals: 1 }),
        agent("open question", 8, { needsYou: "question" }),
        agent("watching", 8, { watches: ["https://github.com/ada/app/pull/7"] }),
        agent("scheduled", 8, {
          schedules: [{ id: "s", message: "m", nextAt: NOW, time: { once: NOW } }],
        }),
        agent("open", 8, { landings: [landing] }),
        agent("merged", 8, { landings: [{ ...landing, stage: "merged", over: true }] }),
      ],
      NOW,
    ).map(({ id }) => id),
  ).toEqual(["merged"]);
});

it("keeps what is put off, and starts over once it is back", () => {
  const put = (until: number, more: Partial<Agent> = {}) =>
    agent(String(until - NOW), 30, { later: { at: NOW - 20 * DAY, until }, ...more });
  const agents = [put(NOW + DAY), put(NOW - DAY), put(NOW - 9 * DAY)];
  expect(quietFamilies(agents, NOW).map(({ id }) => id)).toEqual([String(-9 * DAY)]);
});

it("keeps a quiet parent and siblings while a child has an open question", () => {
  const family = [
    agent("parent", 30),
    agent("child", 30, { parentId: "parent", needsYou: "question" }),
    agent("sibling", 30, { parentId: "parent" }),
  ];
  expect(quietFamilies(family, NOW)).toEqual([]);
});

it("returns exactly the active family it checked, descendants first", () => {
  expect(
    quietFamilies(
      [
        agent("parent", 30),
        agent("child", 30, { parentId: "parent" }),
        agent("grandchild", 2, { parentId: "child" }),
        agent("done", 30),
        agent("helper", 20, { parentId: "done" }),
        agent("orphan", 9, { parentId: "archived-before" }),
      ],
      NOW,
    ).map(({ id }) => id),
  ).toEqual(["helper", "done", "orphan"]);
});
