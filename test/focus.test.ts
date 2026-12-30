import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import type { AgentRow } from "../clients/pi-roam/agent-row.ts";
import type { Approval } from "../web/api.ts";
import { focusOf } from "../web/focus.ts";
import { arriveAt, lastPlace, PLACE_PATHS, placeAt, placePath } from "../web/places.ts";
import { sectionsOf } from "../web/sections.ts";
import { webRequest } from "../src/web.ts";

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

  it("names the helper that asks, and counts a thread that asks once", () => {
    expect(
      cards([
        agent("head", { pinned: true, unread: true }),
        agent("helper", { parentId: "head", needsYou: "question" }),
      ]),
    ).toEqual(["helper said"]);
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
});

describe("places", () => {
  it("opens each from the Worker, and from the device without a connection", () => {
    const worker = readFileSync("web/public/notifications.js", "utf8");
    const kept = /const PAGE = \/(.+)\/;/.exec(worker)?.[1] ?? "nothing";
    for (const path of Object.values(PLACE_PATHS)) {
      expect(new RegExp(kept, "u").test(path)).toBe(true);
      expect(webRequest(new URL(path, "https://agents.example"))).toMatchObject({ kind: "page" });
    }
  });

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
