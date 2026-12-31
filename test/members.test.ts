import { describe, expect, it } from "vite-plus/test";
import { pagePrincipal } from "../src/access.ts";
import { Members, visibleMembers } from "../src/members.ts";
import { nodeSql } from "./node-sql.ts";

const members = () => new Members(nodeSql(), "ada");

describe("the workspace's members", () => {
  it("start with the deployment's owner, who stays an admin", () => {
    const all = members();
    expect(all.list()).toMatchObject([{ owner: "ada", role: "admin" }]);
    expect(all.upsert({ owner: "ada", role: "member", email: "ada@example.com" })).toMatchObject({
      role: "admin",
      email: "ada@example.com",
    });
  });

  it("limits the directory to active names unless the reader is an admin", () => {
    const all = members();
    all.upsert({ owner: "bob", email: "bob@example.com", role: "admin" });
    all.upsert({ owner: "cy", displayName: "Cy", email: "cy@example.com" });
    all.upsert({ owner: "dan" });
    all.disable("dan", 1);
    expect(visibleMembers(all.list(), "member", "ada")).toEqual([
      { owner: "ada", displayName: "ada" },
      { owner: "bob", displayName: "bob" },
      { owner: "cy", displayName: "Cy" },
    ]);
    expect(visibleMembers(all.list(), "admin", "ada")).toMatchObject([
      { owner: "ada", primary: true, role: "admin" },
      { owner: "bob", primary: false, role: "admin", email: "bob@example.com" },
      { owner: "cy", email: "cy@example.com" },
      { owner: "dan", disabled: true },
    ]);
  });

  it("have an email in lower case, which a change of something else keeps", () => {
    const all = members();
    expect(
      all.upsert({ owner: "bob", displayName: "Bob", email: " Bob@Example.com " }),
    ).toMatchObject({ owner: "bob", displayName: "Bob", role: "member", email: "bob@example.com" });
    expect(all.upsert({ owner: "bob", role: "admin" })).toMatchObject({
      displayName: "Bob",
      role: "admin",
      email: "bob@example.com",
    });
    expect(all.byEmail("BOB@example.com")?.owner).toBe("bob");
    expect(all.upsert({ owner: "bob", email: "" }).email).toBeUndefined();
    expect(all.byEmail("bob@example.com")).toBeUndefined();
  });

  it("refuse an email another member has, and what is no email", () => {
    const all = members();
    all.upsert({ owner: "bob", email: "bob@example.com" });
    expect(() => all.upsert({ owner: "cy", email: "BOB@example.com" })).toThrow(
      "bob already has the email bob@example.com",
    );
    expect(all.user("cy")).toBeUndefined();
    for (const email of ["bob", "a@b,c@d", "a b@example.com", "@", "a@"]) {
      expect(() => all.upsert({ owner: "cy", email })).toThrow("Invalid email");
    }
    expect(all.upsert({ owner: "bob", email: "bob@example.com" }).email).toBe("bob@example.com");
  });

  it("open on a table from before members had an email", () => {
    const sql = nodeSql();
    sql.exec(`CREATE TABLE users (owner TEXT PRIMARY KEY, display_name TEXT NOT NULL,
      slack_user_id TEXT UNIQUE, role TEXT NOT NULL, created_at INTEGER NOT NULL, disabled_at INTEGER)`);
    sql.exec("INSERT INTO users VALUES ('bob', 'Bob', 'U1', 'member', 1, NULL)");
    const all = new Members(sql, "ada");
    expect(all.user("bob")).toEqual({
      owner: "bob",
      displayName: "Bob",
      slackUserId: "U1",
      role: "member",
      createdAt: 1,
    });
    expect(all.upsert({ owner: "bob", email: "bob@example.com" })).toMatchObject({
      slackUserId: "U1",
      email: "bob@example.com",
    });
  });

  it("can be disabled and added again, but not the deployment's owner", () => {
    const all = members();
    all.upsert({ owner: "bob", email: "bob@example.com" });
    expect(all.disable("bob", 5)).toMatchObject({ disabledAt: 5, email: "bob@example.com" });
    expect(() => all.disable("ada", 5)).toThrow("primary");
    expect(all.disable("eve", 5)).toBeUndefined();
    expect(all.upsert({ owner: "bob", displayName: "Robert", keepDisabled: true })).toMatchObject({
      disabledAt: 5,
      displayName: "Robert",
    });
    expect(all.upsert({ owner: "bob", displayName: "Rob", status: "preserve" })).toMatchObject({
      disabledAt: 5,
      displayName: "Rob",
    });
    expect(all.upsert({ owner: "bob", status: "enable" }).disabledAt).toBeUndefined();
  });

  it("name who shares agents to the others, while they are active", () => {
    const all = members();
    all.upsert({ owner: "bob" });
    all.upsert({ owner: "cy" });
    all.addSharer("bob");
    all.addSharer("bob");
    all.addSharer("ada");
    expect(all.sharers("cy")).toEqual(["ada", "bob"]);
    expect(all.sharers("bob")).toEqual(["ada"]);
    all.disable("bob", 5);
    expect(all.sharers("cy")).toEqual(["ada"]);
  });
});

describe("who someone is on the page", () => {
  const settings = { emails: new Set(["ada@example.com", "old@example.com"]) };

  it("is the member with the email Access proved, with their role", () => {
    const all = members();
    all.upsert({ owner: "bob", email: "bob@example.com" });
    all.upsert({ owner: "cy", email: "cy@example.com", role: "admin" });
    const who = (email: string) => pagePrincipal(email, all.byEmail(email), settings, "ada");
    expect(who("bob@example.com")).toEqual({ owner: "bob", role: "member" });
    expect(who("cy@example.com")).toEqual({ owner: "cy", role: "admin" });
  });

  it("is the deployment's owner, as an admin, for an allowed email no member has", () => {
    const all = members();
    expect(
      pagePrincipal("ada@example.com", all.byEmail("ada@example.com"), settings, "ada"),
    ).toEqual({ owner: "ada", role: "admin" });
  });

  it("is nobody for another email, and for a disabled member even with an allowed email", () => {
    const all = members();
    all.upsert({ owner: "bob", email: "old@example.com" });
    all.disable("bob", 5);
    expect(pagePrincipal("eve@example.com", all.byEmail("eve@example.com"), settings, "ada")).toBe(
      undefined,
    );
    expect(pagePrincipal("old@example.com", all.byEmail("old@example.com"), settings, "ada")).toBe(
      undefined,
    );
  });
});
