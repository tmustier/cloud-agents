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

  const agents = (text: string) => index.search(text).map(({ agentId }) => agentId);

  it("finds each agent once, at its newest message with every word or its start", () => {
    const found = index.search("deplo release");
    expect(found.map(({ agentId, row }) => [agentId, row])).toEqual([
      ["two", "4-0"],
      ["one", "3-0"],
    ]);
    expect(found[1]?.excerpt).toEqual(["The ", "release", " was ", "deployed", " again"]);
    expect(found[0]?.excerpt[0]?.startsWith("…")).toBe(true);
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
    expect(index.search("again")).toHaveLength(1);
  });
});
