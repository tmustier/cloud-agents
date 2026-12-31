import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import { withAgentIdRanges } from "../src/agent-id-prefix.ts";
import { SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";

const ids = [
  "27156b23-5ba4",
  "27156b2f-0000",
  "2715-aaaa",
  "2eb8b28d-ccdc",
  "2eb8b29a-0001",
  "ffffffff-ffff",
  "0",
];

function sessions(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  new SessionStore(nodeSql(db));
  const message = db.prepare(
    "INSERT INTO messages (agent_id, entry, seq, kind, at, role, text) VALUES (?, ?, 0, 'pi.assistant', ?, 'assistant', ?)",
  );
  const call = db.prepare(
    "INSERT INTO tool_calls (agent_id, entry, call_id, name, arguments, at) VALUES (?, ?, ?, 'bash', '{}', ?)",
  );
  for (const [n, id] of ids.entries()) {
    for (let entry = 0; entry < 30; entry += 1) {
      message.run(id, entry, entry * 1000 + n, `said agent_id LIKE '${id}%' at ${entry}`);
      call.run(id, entry, `c${entry}`, entry * 1000 + n);
    }
  }
  db.exec("ANALYZE");
  return db;
}

const plan = (db: DatabaseSync, query: string) =>
  db
    .prepare(`EXPLAIN QUERY PLAN ${query}`)
    .all()
    .map((row) => String(row["detail"]))
    .join("\n");

describe("agent_id prefixes in sessions queries", () => {
  it("read the agent_id indexes instead of every row", () => {
    const db = sessions();
    for (const query of [
      "SELECT count(*) FROM messages WHERE agent_id LIKE '27156b23%'",
      "SELECT text FROM messages m WHERE m.agent_id LIKE '2eb8b28d-%' AND role = 'assistant' ORDER BY at",
      "SELECT name FROM tool_calls WHERE agent_id LIKE '2eb8%' GROUP BY name",
    ]) {
      expect(plan(db, query)).toMatch(/\bSCAN\b/);
      expect(plan(db, withAgentIdRanges(query))).not.toMatch(/\bSCAN\b/);
      expect(plan(db, withAgentIdRanges(query))).toMatch(
        /SEARCH \w+ USING .*\(agent_id>\? AND agent_id<\?\)/,
      );
    }
  });

  it("answer as before", () => {
    const db = sessions();
    for (const query of [
      "SELECT agent_id, entry FROM messages WHERE agent_id LIKE '27156b2%' ORDER BY agent_id, entry",
      "SELECT agent_id, entry FROM messages WHERE agent_id LIKE '2715%' OR agent_id LIKE 'ffff%' ORDER BY 1, 2",
      "SELECT count(*) FROM messages WHERE NOT agent_id LIKE '2eb8b2%'",
      "SELECT count(*) FROM messages WHERE agent_id LIKE '2eb8b29%' AND at > 3000",
      "SELECT agent_id LIKE '2eb8%' AS mine, count(*) FROM messages GROUP BY 1 ORDER BY 1",
      "SELECT count(*) FROM messages m JOIN tool_calls c ON c.agent_id = m.agent_id AND c.entry = m.entry WHERE c.agent_id LIKE '2715-%'",
      "SELECT count(*) FROM messages WHERE agent_id LIKE 'f%'",
      "SELECT count(*) FROM messages WHERE agent_id LIKE '0%'",
      "SELECT count(*) FROM messages WHERE agent_id LIKE '9%'",
      "SELECT count(*) FROM messages WHERE agent_id LIKE '2715%' = 1",
      "SELECT count(*) FROM messages WHERE agent_id LIKE '2EB8%'",
      "SELECT count(*) FROM messages WHERE text LIKE '%agent_id LIKE ''2eb8%'",
    ]) {
      expect(db.prepare(withAgentIdRanges(query)).all()).toEqual(db.prepare(query).all());
    }
  });

  it("join each hex prefix term by its range, and leave everything else as written", () => {
    expect(
      withAgentIdRanges("SELECT * FROM messages WHERE agent_id LIKE '2eb8b28d%' LIMIT 5"),
    ).toBe(
      "SELECT * FROM messages WHERE (agent_id LIKE '2eb8b28d%' AND agent_id >= '2eb8b28d' AND agent_id < '2eb8b28e') LIMIT 5",
    );
    expect(withAgentIdRanges("SELECT 1 FROM tool_calls c WHERE c.agent_id like '27f%'")).toBe(
      "SELECT 1 FROM tool_calls c WHERE (c.agent_id like '27f%' AND c.agent_id >= '27f' AND c.agent_id < '27g')",
    );
    expect(withAgentIdRanges("SELECT 1 WHERE agent_id LIKE '27-%' AND x")).toBe(
      "SELECT 1 WHERE (agent_id LIKE '27-%' AND agent_id >= '27-' AND agent_id < '27.') AND x",
    );
    for (const query of [
      "SELECT 1 FROM messages WHERE agent_id LIKE '2EB8%'",
      "SELECT 1 FROM messages WHERE agent_id LIKE '2eb8_%'",
      "SELECT 1 FROM messages WHERE agent_id LIKE '%2eb8%'",
      "SELECT 1 FROM messages WHERE agent_id LIKE '2eb8%' ESCAPE '!'",
      "SELECT 1 FROM messages WHERE agent_id LIKE '2eb8%' COLLATE NOCASE",
      "SELECT 1 FROM messages WHERE agent_id LIKE '2eb8%' || ''",
      "SELECT 1 FROM messages WHERE agent_id NOT LIKE '2eb8%'",
      "SELECT 1 FROM messages WHERE x = agent_id LIKE '2eb8%'",
      "SELECT 1 FROM messages WHERE x IS NOT agent_id LIKE '2eb8%'",
      "SELECT 1 FROM messages WHERE at BETWEEN 1 AND 2 AND agent_id LIKE '2eb8%'",
      "SELECT 1 FROM messages WHERE parent_id LIKE '2eb8%'",
      "SELECT 'agent_id LIKE ''2eb8%''' FROM messages",
      "SELECT 1 FROM messages -- agent_id LIKE '2eb8%'",
      "SELECT 1 FROM messages /* agent_id LIKE '2eb8%' */",
      `SELECT "agent_id LIKE '2eb8%'" FROM messages`,
    ]) {
      expect(withAgentIdRanges(query)).toBe(query);
    }
  });
});
