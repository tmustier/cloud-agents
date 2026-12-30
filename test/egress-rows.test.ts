import { beforeEach, expect, it } from "vite-plus/test";
import { MAX_EGRESS_LOG_ROWS, EgressLog } from "../src/egress-rows.ts";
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

const listed = (owner: string, agentId?: string, limit = 5000) =>
  log.list<{ id: number; ts: number }>(owner, agentId, limit).map(({ ts }) => ts);

it("keeps at least the newest entries, dropping the older half whole once the newer one is full", () => {
  const total = 3 * MAX_EGRESS_LOG_ROWS + 7;
  const writes: Array<string> = [];
  const counted: Sql = {
    exec<Row extends Record<string, SqlStorageValue>>(
      query: string,
      ...bindings: Array<string | number | null>
    ) {
      if (!query.startsWith("SELECT")) {
        writes.push(query.split(" ").slice(0, 2).join(" "));
      }
      return sql.exec<Row>(query, ...bindings);
    },
  };
  log = new EgressLog(counted);
  writes.length = 0;
  for (let ts = 1; ts <= total; ts++) {
    log.write({ ...entry, ts });
  }
  expect(writes.filter((write) => write === "INSERT INTO")).toHaveLength(total);
  expect(writes.filter((write) => write === "DROP TABLE")).toHaveLength(3);
  expect(writes.filter((write) => write === "DELETE FROM")).toHaveLength(0);
  const kept = listed("ada");
  expect(kept[0]).toBe(total);
  expect(kept).toHaveLength(MAX_EGRESS_LOG_ROWS + 7);
  expect(kept).toEqual(kept.toSorted((a, b) => b - a));
  expect(listed("ada", undefined, 3)).toEqual([total, total - 1, total - 2]);
});

it("lists one agent's entries, across both tables, and goes on after Control starts again", () => {
  for (let ts = 1; ts <= MAX_EGRESS_LOG_ROWS + 2; ts++) {
    log.write({ ...entry, ts, agentId: ts % 2 === 0 ? "a2" : "a1" });
  }
  log = new EgressLog(sql);
  log.write({ ...entry, ts: 9999, agentId: "a2" });
  expect(listed("ada", "a2", 3)).toEqual([9999, MAX_EGRESS_LOG_ROWS + 2, MAX_EGRESS_LOG_ROWS]);
  expect(listed("ada", "a1").length).toBe(MAX_EGRESS_LOG_ROWS / 2 + 1);
  expect(listed("bob")).toEqual([]);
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
  ).toEqual([{ name: "egress_logs" }, { name: "egress_logs_older" }]);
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
