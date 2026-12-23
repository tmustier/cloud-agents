import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { parseVisitsQuery, VISITS_SQL, visitsParameters, visitsText } from "../src/site-visits.ts";
import type { VisitRow, VisitsQuery } from "../src/site-visits.ts";

const database = new DatabaseSync(":memory:");
database.exec(`CREATE TABLE events (ts TEXT, source TEXT, event TEXT, client_kind TEXT, user_email TEXT,
  slug TEXT, route TEXT, tool TEXT, action TEXT, target TEXT, query TEXT, status INTEGER)`);
const add = database.prepare("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
const who = "someone@example.com";
const human = "human_browser";
add.run(
  "2026-12-19T13:00:00.000Z",
  "kb_view",
  "request",
  human,
  who,
  null,
  "item",
  null,
  null,
  "x/1",
  null,
  500,
);
add.run(
  "2026-12-23T18:00:00.000Z",
  "kb_view",
  "request",
  human,
  who,
  null,
  "item",
  null,
  null,
  "x/1",
  null,
  200,
);
add.run(
  "2026-12-23T18:01:00.000Z",
  "kb_view",
  "request",
  human,
  who,
  null,
  "item",
  null,
  null,
  "x/1",
  null,
  200,
);
add.run(
  "2026-12-23T18:02:00.000Z",
  "kb_view",
  "request",
  human,
  who,
  null,
  "search",
  null,
  null,
  null,
  "private words",
  200,
);
add.run(
  "2026-12-23T18:03:00.000Z",
  "kb_view",
  "beacon",
  human,
  who,
  null,
  "/x/1",
  null,
  "pageview",
  null,
  null,
  204,
);
add.run(
  "2026-12-23T18:04:00.000Z",
  "kb_mcp",
  "mcp_call",
  "mcp_agent",
  who,
  null,
  "/mcp",
  "similar",
  "tools/call",
  null,
  null,
  502,
);

function read(site: string, since: string, page = ""): string {
  const query = parseVisitsQuery(site, since, page);
  if (query === undefined) {
    throw new Error("unreadable");
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The columns are those of VISITS_SQL.
  const rows = database.prepare(VISITS_SQL).all(...visitsParameters(query)) as Array<VisitRow>;
  return visitsText(query satisfies VisitsQuery, rows);
}

it("counts visits since a time, without who came or what they searched for", () => {
  const text = read("kb-view", "2026-12-23T00:00:00Z");
  expect(text).toContain("3 visits to kb-view");
  expect(text).toContain("0 answered with a server error");
  expect(text).toContain("- item x/1: 2 times, answered 200");
  expect(text).not.toContain("private words");
  expect(text).not.toContain(who);
});

it("looks at one page, and shows errors first", () => {
  const text = read("kb-view", "2026-12-01T00:00:00Z", "x/1");
  expect(text).toContain("3 visits");
  expect(text.indexOf("answered 500")).toBeLessThan(text.indexOf("answered 200"));
  expect(read("kb-mcp", "2026-12-23T00:00:00Z", "similar")).toContain("answered 502");
  expect(read("kb-view", "2026-12-24T00:00:00Z")).toContain("No visits");
});

it("refuses other sites and unreadable times", () => {
  expect(parseVisitsQuery("cloud-agents", "2026-12-23", "")).toBeUndefined();
  expect(parseVisitsQuery("kb-view", "yesterday", "")).toBeUndefined();
});
