import { expect, it } from "vite-plus/test";
import { SailboxLedger } from "../src/sailbox-costs.ts";
import { nodeSql } from "./node-sql.ts";

const now = Date.parse("2026-12-30T10:40:15Z");
const start = "2026-12-30T00:00:00Z";
function ledger() {
  const sql = nodeSql();
  sql.exec(
    "CREATE TABLE agents (owner TEXT, id TEXT, sandbox_provider TEXT, sandbox_trial TEXT, created_at INTEGER)",
  );
  sql.exec(
    `INSERT INTO agents VALUES ('ada','a','sailbox',NULL,?),('ada','b','e2b',NULL,?),('eve','c','sailbox',NULL,?)`,
    Date.parse("2026-11-30T18:00:00Z"),
    now,
    now,
  );
  return new SailboxLedger(sql);
}
const day = (cost: number) => ({ key: start, start_at: start, cost_usd_nanos: cost });
const name = (id: string, cost: number) => ({ key: id, name: id, cost_usd_nanos: cost });
function pages() {
  const asked: Array<URL> = [];
  const replies: Array<unknown> = [];
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    asked.push(url);
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer key");
    return Response.json(replies.shift());
  };
  const page = (by: string, groups: Array<unknown>, more = false) =>
    replies.push({ group_by: by, groups, has_more: more, pricing_configured: true });
  const store = ledger();
  const read = (at: number, kept = false, owner = "ada", month = "2026-12") =>
    store.bill(owner, month, at, 60_000, kept, "key", async () => "app_runtime", send);
  return { asked, replies, read, page };
}

it("attributes only this owner’s runtime Sailboxes, paging the same window and combining repeated names", async () => {
  const { asked, page, read } = pages();
  expect(await read(now, false, "nobody")).toEqual({ months: [] });
  expect(await read(now, true)).toMatchObject({ months: ["2026-11", "2026-12"], isOld: true });
  expect(asked).toHaveLength(0);
  page("day", [day(100)]);
  page("name", [name("a", 7)], true);
  page("name", [name("a", 8), name("b", 15), name("c", 50), name("other-worker", 20)]);
  expect((await read(now)).sailbox).toEqual({
    readAt: now,
    rows: [{ day: "2026-12-30", agentId: "a", cost: 15e-9 }],
  });
  expect((await read(now, true, "eve")).sailbox?.rows).toEqual([]);
  expect(asked.map((url) => url.searchParams.get("group_by"))).toEqual(["day", "name", "name"]);
  for (const url of asked) {
    expect(url.origin + url.pathname).toBe(
      "https://sailbox-api.sailresearch.com/v1/sailboxes/spend",
    );
    expect(url.searchParams.get("app_id")).toBe("app_runtime");
    expect(url.searchParams.get("to")).toBe("2026-12-30T10:40:00.000Z");
  }
  expect(asked[2]?.searchParams.get("starting_after")).toBe("a");
  expect(asked[2]?.searchParams.get("from")).toBe("2026-12-30T00:00:00.000Z");
});

it("reads only changed days on refresh and retains the last complete reading when pricing or pages are missing", async () => {
  const { asked, page, read, replies } = pages();
  page("day", [day(100)]);
  page("name", [name("a", 100)]);
  const first = await read(now);
  await read(now + 1);
  await read(now + 60_000, true);
  expect(asked).toHaveLength(2);
  page("day", [day(100)]);
  await read(now + 60_000);
  expect(asked).toHaveLength(3);
  page("day", [day(200)]);
  page("name", [], true);
  expect((await read(now + 120_000)).sailbox).toEqual({
    ...first.sailbox,
    readAt: now + 60_000,
    failed: true,
  });
  replies.push({ group_by: "day", has_more: false, pricing_configured: false, groups: [] });
  expect((await read(now + 120_000)).sailbox?.failed).toBe(true);
  page("day", [day(200)]);
  page("name", [name("a", 200)]);
  expect((await read(now + 120_000)).sailbox?.rows[0]?.cost).toBe(200e-9);
});
