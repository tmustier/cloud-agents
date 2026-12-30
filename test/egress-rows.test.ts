import { beforeEach, expect, it } from "vite-plus/test";
import { EGRESS_TRIM_EVERY, MAX_EGRESS_LOG_ROWS, EgressLog } from "../src/egress-rows.ts";
import type { Sql } from "../src/sql.ts";
import { nodeSql } from "./node-sql.ts";

let sql: Sql;
let log: EgressLog;

beforeEach(() => {
  sql = nodeSql();
  log = new EgressLog(sql);
});

const entry = {
  owner: "ada",
  agentId: "a1",
  ts: 1,
  method: "GET",
  scheme: "https",
  host: "example.com",
  path: "/",
  status: 200,
  allowed: true,
  durationMs: 1,
};

const write = (owner: string, ts: number) => log.write({ ...entry, owner, ts });

const kept = (owner: string) =>
  sql
    .exec<{ count: number; oldest: number; newest: number }>(
      "SELECT COUNT(*) AS count, MIN(ts) AS oldest, MAX(ts) AS newest FROM egress_logs WHERE owner = ?",
      owner,
    )
    .toArray()[0];

it("keeps each owner's newest entries, trimming to the cap now and then rather than on every request", () => {
  const total = MAX_EGRESS_LOG_ROWS + 3 * EGRESS_TRIM_EVERY + 7;
  for (let ts = 1; ts <= total; ts++) {
    write("ada", ts);
    if (ts % 10 === 0) {
      write("bob", ts);
    }
  }
  const ada = kept("ada");
  expect(ada?.newest).toBe(total);
  expect(ada?.count).toBeGreaterThanOrEqual(MAX_EGRESS_LOG_ROWS);
  expect(ada?.count).toBeLessThan(MAX_EGRESS_LOG_ROWS + EGRESS_TRIM_EVERY);
  expect(kept("bob")).toEqual({ count: Math.floor(total / 10), oldest: 10, newest: 2300 });
});

it("keeps everything below the cap", () => {
  for (let ts = 1; ts <= 3 * EGRESS_TRIM_EVERY; ts++) {
    write("ada", ts);
  }
  expect(kept("ada")).toEqual({ count: 3 * EGRESS_TRIM_EVERY, oldest: 1, newest: 300 });
});

it("gives an older log its present shape, keeping its entries and their order", () => {
  const old = nodeSql();
  old.exec(`CREATE TABLE egress_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL, agent_id TEXT NOT NULL, ts INTEGER NOT NULL,
    method TEXT NOT NULL, scheme TEXT NOT NULL, host TEXT NOT NULL, path TEXT NOT NULL,
    status INTEGER NOT NULL, allowed INTEGER NOT NULL, credential TEXT, duration_ms INTEGER NOT NULL)`);
  old.exec("CREATE INDEX idx_egress_owner_agent_ts ON egress_logs (owner, agent_id, ts DESC)");
  for (const ts of [1, 2, 3]) {
    old.exec(
      `INSERT INTO egress_logs (owner, agent_id, ts, method, scheme, host, path, status, allowed, duration_ms)
       VALUES ('ada', 'a1', ?, 'GET', 'https', 'example.com', '/', 200, 1, 1)`,
      ts,
    );
  }
  old.exec("DELETE FROM egress_logs WHERE ts = 1");
  new EgressLog(old);
  new EgressLog(old).write({ ...entry, owner: "ada", ts: 4, bytes: 9 });
  expect(
    old.exec("SELECT name FROM sqlite_master WHERE name LIKE '%egress%' ORDER BY name").toArray(),
  ).toEqual([{ name: "egress_logs" }]);
  expect(
    old
      .exec<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'egress_logs'")
      .toArray()[0]?.sql,
  ).not.toContain("AUTOINCREMENT");
  expect(old.exec("SELECT id, ts, bytes FROM egress_logs ORDER BY id").toArray()).toEqual([
    { id: 2, ts: 2, bytes: null },
    { id: 3, ts: 3, bytes: null },
    { id: 4, ts: 4, bytes: 9 },
  ]);
});

it("resumes a partly filled batch after eviction and reads only the excess to trim", () => {
  for (let i = 1; i <= MAX_EGRESS_LOG_ROWS + 1; i++) {
    write("ada", i);
  }
  const offsets: Array<string | number | null | ArrayBuffer | undefined> = [];
  let counts = 0;
  log = new EgressLog({
    exec: (query, ...values) => {
      if (query.includes("OFFSET")) {
        offsets.push(values.at(-1));
      }
      if (query.includes("COUNT(")) {
        counts++;
      }
      return sql.exec(query, ...values);
    },
  });
  const total = MAX_EGRESS_LOG_ROWS + 2 * EGRESS_TRIM_EVERY;
  for (let i = MAX_EGRESS_LOG_ROWS + 2; i <= total; i++) {
    write("ada", i);
  }
  expect(counts).toBe(1);
  expect(offsets).toEqual([EGRESS_TRIM_EVERY - 1, EGRESS_TRIM_EVERY - 1]);
  expect(kept("ada")).toEqual({
    count: MAX_EGRESS_LOG_ROWS,
    oldest: 2 * EGRESS_TRIM_EVERY + 1,
    newest: total,
  });
});
