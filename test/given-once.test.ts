import { describe, expect, it, vi } from "vite-plus/test";
import { onceName, parseGiven } from "../src/fill-ask.ts";
import { GivenOnce, ONCE_MS } from "../src/given-once.ts";
import { withoutTyped } from "../src/typed-secrets.ts";
import { nodeSql } from "./node-sql.ts";

const push = vi.hoisted(() => vi.fn<(job: { time: number }) => Promise<void>>());
vi.mock("agents/lifecycle", () => ({
  LifecycleCapability: class {
    lifecycle = { jobs: { get: () => undefined, push } };
  },
}));

const NOW = 1_800_000_000_000;
const SITE = "accounts.example.com";
const given = (value: string, name = "once:password") => ({
  site: SITE,
  values: [{ name, value }],
});

function ticketOf(made: { ticket: string } | { error: string }): string {
  if ("error" in made) {
    throw new Error(made.error);
  }
  return made.ticket;
}

describe("what an owner gives for one use", () => {
  it("is typed once, by that agent and on that site", async () => {
    const store = new GivenOnce(nodeSql());
    await store.give("a", given("kiwi 42 "), NOW);
    expect(store.ticket("b", "once:password", SITE, NOW)).toHaveProperty("error");
    expect(store.problem("a", "once:password", "example.com", NOW)).toContain(`for ${SITE}`);
    expect(store.problem("a", "once:password", `evil-${SITE}`, NOW)).toContain("isn't typed");
    expect(store.problem("a", "once:password", `eu.${SITE}`, NOW)).toContain("isn't typed");
    expect(store.problem("a", "once:pin", SITE, NOW)).toContain("There still is once:password");
    const first = ticketOf(store.ticket("a", "once:password", SITE, NOW));
    const second = ticketOf(store.ticket("a", "once:password", SITE, NOW));
    expect(store.redeem("a", first, NOW)).toBeUndefined();
    expect(store.redeem("b", second, NOW)).toBeUndefined();
    expect(store.redeem("a", second, NOW)).toEqual({ text: "kiwi 42 " });
    expect(store.redeem("a", second, NOW)).toBeUndefined();
    expect(store.problem("a", "once:password", SITE, NOW)).toContain("typed already");
  });

  it("refuses to redeem a row already marked is_used = 1 even if a ticket is present", async () => {
    const sql = nodeSql();
    const store = new GivenOnce(sql);
    await store.give("a", given("secret-val"), NOW);
    const ticket = ticketOf(store.ticket("a", "once:password", SITE, NOW));
    sql.exec("UPDATE given_once SET is_used = 1 WHERE ticket = ?", ticket);
    expect(store.redeem("a", ticket, NOW)).toBeUndefined();
  });

  it("is replaced by what is given next, and struck out until its time is up", async () => {
    const store = new GivenOnce(nodeSql());
    await store.give("a", given("first-one"), NOW);
    await store.give("a", given("second-one"), NOW + 1);
    const ticket = ticketOf(store.ticket("a", "once:password", SITE, NOW + 1));
    expect(store.redeem("a", ticket, NOW + 1)).toEqual({ text: "second-one" });
    expect(withoutTyped("first-one, second-one", store.typedFor("a", NOW + 1))).toBe(
      "[once:password], [once:password]",
    );
    expect(store.typedFor("b", NOW + 1)).toEqual([]);
  });

  it("is deleted after its time, used or not", async () => {
    const sql = nodeSql();
    const store = new GivenOnce(sql);
    push.mockClear();
    await store.give("a", given("kiwi42"), NOW);
    expect(push).toHaveBeenCalledWith(expect.objectContaining({ time: NOW + ONCE_MS }));
    expect(store.ticket("a", "once:password", SITE, NOW + ONCE_MS)).toHaveProperty("error");
    store.forget(NOW + ONCE_MS);
    expect(sql.exec("SELECT * FROM given_once").toArray()).toEqual([]);
  });

  it("has a name no secret can have, and is refused without being repeated", () => {
    expect(onceName(" Código (6 dígitos) ")).toBe("once:código-6-dígitos");
    expect(parseGiven(given("kiwi42"))).toEqual(given("kiwi42"));
    for (const wrong of [
      given("kiwi\n42"),
      given(""),
      given("kiwi42", "PASSWORD"),
      { site: "", values: given("kiwi42").values },
      { site: SITE, values: [] },
      undefined,
    ]) {
      expect(() => parseGiven(wrong)).toThrow(/^(?!.*kiwi)/s);
    }
  });
});
