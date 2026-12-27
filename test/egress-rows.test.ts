import { beforeEach, expect, it } from "vite-plus/test";
import { EGRESS_TRIM_EVERY, MAX_EGRESS_LOG_ROWS, writeEgress } from "../src/egress-rows.ts";
import type { Sql } from "../src/sql.ts";
import { nodeSql } from "./node-sql.ts";

let sql: Sql;

beforeEach(() => {
  sql = nodeSql();
  sql.exec(`CREATE TABLE egress_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL, agent_id TEXT NOT NULL, ts INTEGER NOT NULL,
    method TEXT NOT NULL, scheme TEXT NOT NULL, host TEXT NOT NULL, path TEXT NOT NULL,
    status INTEGER NOT NULL, allowed INTEGER NOT NULL, credential TEXT, duration_ms INTEGER NOT NULL, bytes INTEGER)`);
});

const write = (owner: string, ts: number) =>
  writeEgress(sql, {
    owner,
    agentId: "a1",
    ts,
    method: "GET",
    scheme: "https",
    host: "example.com",
    path: "/",
    status: 200,
    allowed: true,
    durationMs: 1,
  });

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
