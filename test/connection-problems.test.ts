import { describe, expect, it } from "vitest";
import { planSearch, problemOf } from "../src/connection-problems.ts";
import { addedConnectorsText, parseAddedConnector } from "../src/connector-policy.ts";

const gmail = parseAddedConnector("gmail", { service: "gmail", access: "open" });
const alt = parseAddedConnector("gmail-alt", { service: "gmail", account: "alt" });
const post = parseAddedConnector("post", { url: "https://post.example.com/mcp" });
const all = [gmail, alt, post];
const row = { id: "gmail-alt", auth: "client", offered: 0 } as const;
const unsigned = problemOf({ ...row, state: "not connected" });
const problems = unsigned === undefined ? [] : [unsigned];

describe("a connection that doesn't work", () => {
  it("is told apart from one that does, or that agents may still reach", () => {
    expect(problemOf({ ...row, state: "ready", offered: 9 })).toBeUndefined();
    expect(problemOf({ ...row, state: "failed", offered: 9, recovery: "retry" })).toBeUndefined();
    expect(problemOf({ ...row, state: "connecting", offered: 9 })).toBeUndefined();
    for (const state of ["not connected", "authenticating"]) {
      expect(problemOf({ ...row, state, offered: 9 })).toMatchObject({ signIn: true });
    }
    expect(
      problemOf({ ...row, state: "failed", offered: 9, error: "Ended.", recovery: "sign-in" }),
    ).toEqual({ id: "gmail-alt", why: "Ended.", signIn: true });
    expect(problemOf({ ...row, state: "failed", error: "It timed out." })).toEqual({
      id: "gmail-alt",
      why: "It timed out.",
      signIn: false,
    });
    expect(problemOf({ ...row, auth: "bearer", state: "not connected" })).toMatchObject({
      why: "It has no API key yet.",
      signIn: false,
    });
  });

  it("is not described as one that can be read", () => {
    const text = addedConnectorsText(all, problems) ?? "";
    const line = (id: string) => text.split("\n").find((one) => one.startsWith(`- ${id}:`));
    expect(line("gmail-alt")).toContain("Not working now: Your owner hasn't finished signing in");
    expect(line("gmail-alt")).not.toContain("You can read");
    expect(line("gmail")).toContain("You can read and make changes");
    expect(addedConnectorsText(all)).not.toContain("Not working");
  });

  it.each(["gmail-alt search_threads", "gmail-alt__search_threads", "Gmail alt search"])(
    "answers a search for %s without another account's tools",
    (query) => {
      const plan = planSearch(query, all, problems);
      expect(plan).toMatchObject({ isOver: true });
      expect(plan.note).toContain("gmail-alt: Not working now");
      expect(plan.note).toContain("Tools of gmail are left out");
      expect([...plan.hidden].toSorted()).toEqual(["gmail", "gmail-alt"]);
    },
  );

  it("leaves a search for others alone, and never offers its tools", () => {
    for (const query of ["gmail search_threads", "email search", "post list"]) {
      const plan = planSearch(query, all, problems);
      expect(plan).toMatchObject({ broken: [], isOver: false });
      expect(plan.note).toBeUndefined();
      expect([...plan.hidden]).toEqual(["gmail-alt"]);
    }
    const both = planSearch("gmail and gmail-alt search", all, problems);
    expect(both).toMatchObject({ isOver: false });
    expect([...both.hidden]).toEqual(["gmail-alt"]);
    expect(both.note).toContain("gmail-alt: Not working now");
  });
});
