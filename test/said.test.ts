import { describe, expect, it } from "vite-plus/test";
import { matchOf, saidIn, SaidIndex } from "../src/said.ts";
import type { TimelineEntry } from "../src/timeline.ts";
import { nodeSql } from "./node-sql.ts";

const entry = (id: number, over: Partial<TimelineEntry> & { text?: string }): TimelineEntry => {
  const { text = "", ...rest } = over;
  return { id, role: "user", at: id * 1000, parts: [{ type: "text", text }], ...rest };
};

describe("what was said", () => {
  it("is what people and agents wrote, without what a tool or another conversation has", () => {
    const said = saidIn([
      entry(1, { text: "Fix the login", source: "user" }),
      entry(2, {
        role: "assistant",
        parts: [
          { type: "thinking", text: "Hmm" },
          { type: "text", text: "It was the cookie." },
          { type: "tool_call", callId: "c", name: "bash", arguments: { command: "ls" } },
        ],
      }),
      entry(3, {
        role: "tool",
        parts: [{ type: "tool_result", callId: "c", name: "bash", text: "a b", isError: false }],
      }),
      entry(4, {
        text: "[source=agent author=Boss requester=x]\n\nAlso the logout",
        source: "agent",
      }),
      entry(5, {
        text: 'Child agent "x" (y) finished operation z:\n\nDone',
        source: "child_result",
      }),
      entry(6, { text: "Check the site", source: "schedule" }),
      entry(7, { role: "summary", text: "Earlier" }),
      entry(8, { role: "assistant", parts: [] }),
    ]);
    expect(said.map(({ entry: id, part, text }) => [id, part, text])).toEqual([
      [1, undefined, "Fix the login"],
      [2, 1, "It was the cookie."],
      [4, undefined, "Also the logout"],
    ]);
  });
});

describe("searching", () => {
  const index = new SaidIndex(nodeSql());
  const say = (agentId: string, id: number, text: string) =>
    index.add(agentId, [{ entry: id, at: id, part: 0, text }]);
  say("one", 1, "Deploying the release branch to Cloudflare");
  say("one", 2, "Nothing here");
  say("one", 3, "The release was deployed again");
  say(
    "two",
    4,
    `We changed src/agent.ts and said "it's fine" ${"filler ".repeat(100)}release deploy`,
  );
  say("three", 5, "Un café près de la gare");

  const agents = (text: string) => index.search(text).found.map(({ agentId }) => agentId);

  it("finds each agent once, at its newest message with every word or its start", () => {
    const { found } = index.search("deplo release");
    expect(found.map(({ agentId, row }) => [agentId, row])).toEqual([
      ["one", "3-0"],
      ["two", "4-0"],
    ]);
    expect(found[0]?.excerpt).toEqual(["The ", "release", " was ", "deployed", " again"]);
    expect(found[1]?.excerpt[0]?.startsWith("…")).toBe(true);
  });

  it("takes paths, accents and signs as they come", () => {
    expect(agents("src/agent.ts")).toEqual(["two"]);
    expect(agents("cafe")).toEqual(["three"]);
    expect(agents(`"it's fine"`)).toEqual(["two"]);
    expect(agents("NOT OR near( * ^ release:")).toEqual([]);
    expect(agents(" — * ")).toEqual([]);
    expect(matchOf("  ")).toBeUndefined();
  });

  it("counts a message sent twice once", () => {
    say("one", 3, "The release was deployed again");
    expect(index.search("again").found).toHaveLength(1);
  });
});

describe("ranking", () => {
  const index = new SaidIndex(nodeSql());
  const now = Date.now();
  const HOUR = 3_600_000;
  const say = (agentId: string, messages: ReadonlyArray<string>, hoursAgo = 1) =>
    index.add(
      agentId,
      messages.map((text, entry) => ({ entry, at: now - hoursAgo * HOUR, text })),
    );
  const filler = Array.from({ length: 30 }, () => "Unrelated work");
  say("about", ["Swiping is broken", "Looking", ...filler], 5);
  say("mentions", ["Fix the bill", ...filler, "The swipe moved"]);
  say("helper", ["Test each swipe", "The swipe works"]);
  say("apart", ["The kettle leaks", "It was the gasket"]);
  say("old", ["The harbour ferry"], 24 * 60);
  say("new", ["The harbour ferry"], 24);
  say("letters", ["keyboard", "keyboard", "keyboard"]);
  const own = ["about", "mentions", "apart", "old", "new", "letters"];
  const ids = (text: string) => index.search(text, own).found.map(({ agentId }) => agentId);

  it("puts a conversation about it first, then ones that mention it, then those of helpers", () => {
    expect(ids("swipe")).toEqual(["about", "mentions", "helper"]);
    expect(ids("swipes")).toEqual(["about", "mentions", "helper"]);
    expect(ids("swiping")).toEqual(["about", "mentions", "helper"]);
  });

  it("puts the newer of two alike first", () => {
    expect(ids("harbour ferry")).toEqual(["new", "old"]);
  });

  it("finds a thread whose messages have the words between them", () => {
    expect(ids("kettle gasket")).toEqual(["apart"]);
    expect(ids("kettle keyboard")).toEqual([]);
  });

  it("corrects a word that nobody said, and says so", () => {
    const search = index.search("keybaord", own, true);
    expect(search.corrected).toBe("keyboard");
    expect(search.found.map(({ agentId }) => agentId)).toEqual(["letters"]);
    expect(index.search("keybaord", own)).toEqual({ found: [] });
    expect(index.search("zzzzzz", own, true)).toEqual({ found: [] });
  });

  it("leaves a lone letter to names", () => {
    expect(ids("k")).toEqual([]);
    expect(ids("k keyboard")).toEqual(["letters"]);
  });
});
