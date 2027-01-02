import { describe, expect, it } from "vite-plus/test";
import { parseAppBatch } from "../src/app-events.ts";
import type { AgentRecord } from "../src/protocol.ts";
import { asTable, parseQueryResult } from "../src/session-query.ts";
import { rowsOf, SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";

const usage = (cost: number) => ({
  input: 100,
  output: 20,
  cacheRead: 50,
  cacheWrite: 0,
  totalTokens: 170,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});

const said = (id: number, at: number, text: string, source = "user") => ({
  id,
  kind: "cloud.message",
  data: { source, author: "ada" },
  model: [{ role: "user" as const, content: text, timestamp: at }],
});

const answer = (id: number, at: number, text: string, call?: string, name = "bash") => ({
  id,
  kind: "pi.assistant",
  model: [
    {
      role: "assistant" as const,
      content: [
        { type: "text" as const, text },
        ...(call === undefined
          ? []
          : [{ type: "toolCall" as const, id: call, name, arguments: { command: "ls" } }]),
      ],
      api: "anthropic-messages" as const,
      provider: "anthropic",
      model: "claude",
      usage: usage(0.5),
      stopReason: call === undefined ? ("stop" as const) : ("toolUse" as const),
      timestamp: at,
      durationMs: 1500,
    },
  ],
});

const result = (id: number, at: number, call: string) => ({
  id,
  kind: "pi.tool",
  model: [
    {
      role: "toolResult" as const,
      toolCallId: call,
      toolName: "bash",
      content: [{ type: "text" as const, text: "a b" }],
      isError: false,
      timestamp: at,
      durationMs: 300,
    },
  ],
});

const agent = (
  id: string,
  updatedAt: number,
  status: AgentRecord["status"] = "idle",
): AgentRecord => ({
  id,
  owner: "ada",
  requester: "ada",
  name: `Agent ${id}`,
  task: "Count files",
  model: "anthropic/claude",
  createdAt: 0,
  status,
  sandbox: true,
  pendingApprovals: 0,
  usageInput: 0,
  usageOutput: 0,
  usageCost: 1.5,
  updatedAt,
});

describe("the sessions database", () => {
  it("backfills execution targets and updates running state for existing agents", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    store.setAgents([agent("a", 0)]);
    sql.exec("ALTER TABLE agents DROP COLUMN target");
    sql.exec("ALTER TABLE agents DROP COLUMN sandbox");
    const upgraded = new SessionStore(sql);
    upgraded.setAgents([{ ...agent("a", 1), target: "runner:mac", sandbox: false }, agent("b", 1)]);
    expect(
      sql.exec("SELECT agent_id, target, sandbox FROM agents ORDER BY agent_id").toArray(),
    ).toEqual([
      { agent_id: "a", target: "runner:mac", sandbox: 0 },
      { agent_id: "b", target: "sandbox", sandbox: 1 },
    ]);
    upgraded.setAgents([{ ...agent("a", 2), target: "runner:mac" }]);
    expect(sql.exec("SELECT sandbox FROM agents WHERE agent_id='a'").toArray()).toEqual([
      { sandbox: 1 },
    ]);
  });

  it("writes only the agents that changed since the last copy", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    const changes = () =>
      Number(sql.exec<{ n: number }>("SELECT total_changes() AS n").toArray()[0]?.n);
    store.setAgents([agent("a", 1), agent("b", 1)]);
    const before = changes();
    store.setAgents([agent("a", 1), agent("b", 1)]);
    expect(changes()).toBe(before);
    store.setAgents([agent("a", 1), agent("b", 2, "running")]);
    expect(changes()).toBe(before + 1);
    expect(sql.exec("SELECT status, updated_at FROM agents WHERE agent_id='b'").toArray()).toEqual([
      { status: "running", updated_at: 2 },
    ]);
  });

  it("has a row for each message, with when it happened, its model, tokens, cost and how long it took", () => {
    const { messages, toolCalls } = rowsOf([
      said(1, 1000, "Count the files"),
      answer(2, 2000, "Counting", "c1"),
      result(3, 4000, "c1"),
    ]);
    expect(messages.map(({ role, at, text, source }) => ({ role, at, text, source }))).toEqual([
      { role: "user", at: 1000, text: "Count the files", source: "user" },
      { role: "assistant", at: 2000, text: "Counting", source: null },
      { role: "tool_result", at: 4000, text: "a b", source: null },
    ]);
    expect(messages[1]).toMatchObject({
      model: "anthropic/claude",
      cost: 0.5,
      durationMs: 1500,
      inputTokens: 100,
    });
    expect(messages[2]).toMatchObject({
      toolCallId: "c1",
      toolName: "bash",
      isError: 0,
      durationMs: 300,
    });
    expect(toolCalls).toEqual([
      { entry: 2, callId: "c1", name: "bash", arguments: '{"command":"ls"}', at: 2000 },
    ]);
  });

  it("copies each entry once, and says which agents may have more", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    const agents = [agent("a", 5000), agent("b", 5000, "running")];
    store.setAgents(agents);
    expect(store.behind(agents)).toEqual([
      { id: "a", through: -1 },
      { id: "b", through: -1 },
    ]);
    const page = { ...rowsOf([said(1, 1000, "Count"), answer(2, 2000, "Done")]), through: 2 };
    store.add("a", page, 6000);
    store.add("a", page, 6000);
    store.add("b", { messages: [], toolCalls: [], through: -1 }, 6000);
    expect(sql.exec("SELECT COUNT(*) AS n FROM messages").toArray()).toEqual([{ n: 2 }]);
    expect(store.behind(agents)).toEqual([{ id: "b", through: -1 }]);
    expect(store.behind([agent("a", 7000)])).toEqual([{ id: "a", through: 2 }]);
  });

  it("finds a call's result, and a result's call, without reading the rest of the agent's messages", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    sql.exec(`INSERT INTO tool_calls
      WITH RECURSIVE seq(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM seq WHERE v<2000)
      SELECT v/200, v, v, 'bash', '{}', v FROM seq`);
    sql.exec(`INSERT INTO messages (agent_id,entry,seq,kind,role,text,tool_call_id,at)
      SELECT agent_id,entry+1,0,'tool','tool_result','text',call_id,at FROM tool_calls`);
    store.optimize();
    const plan = sql
      .exec<{ detail: string }>(
        `EXPLAIN QUERY PLAN SELECT t.name, m.duration_ms FROM tool_calls t
         JOIN messages m ON m.agent_id = t.agent_id AND m.tool_call_id = t.call_id`,
      )
      .toArray()
      .map(({ detail }) => detail);
    expect(plan[1]).toMatch(/\(agent_id=\? AND (?:tool_)?call_id=\?\)/);
  });

  it("looks up individual results when comparing parallel calls and their retries", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    sql.exec(`INSERT INTO tool_calls
      WITH RECURSIVE seq(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM seq WHERE v<20000)
      SELECT v/200, v/2, v, CASE v%2 WHEN 0 THEN 'bash' ELSE 'read' END, '{}', v FROM seq`);
    sql.exec(`INSERT INTO messages (agent_id,entry,seq,kind,role,text,tool_call_id,at)
      SELECT agent_id,at,1,'tool','tool_result','text',call_id,at FROM tool_calls`);
    store.optimize();
    const plan = sql
      .exec<{ detail: string }>(`EXPLAIN QUERY PLAN
      SELECT t.entry, sum(exists(
        SELECT 1 FROM tool_calls rr JOIN messages r ON r.agent_id=rr.agent_id AND r.tool_call_id=rr.call_id
        WHERE rr.agent_id=t.agent_id AND rr.entry>t.entry AND rr.arguments=t.arguments AND r.text LIKE '%image%'))
      FROM tool_calls t JOIN messages m ON m.agent_id=t.agent_id AND m.tool_call_id=t.call_id
      JOIN tool_calls b ON b.agent_id=t.agent_id AND b.entry=t.entry AND b.name='bash'
      WHERE t.name='read' AND m.text LIKE '%ENOENT%' GROUP BY t.entry`)
      .toArray()
      .map(({ detail }) => detail);
    for (const alias of ["m", "r"]) {
      expect(plan).toContain(
        `SEARCH ${alias} USING INDEX messages_call (agent_id=? AND tool_call_id=?)`,
      );
    }
  });

  it("links each report to its own model call across pages, repeated copies and reused call IDs", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    store.setAgents([
      { ...agent("a", 1000), repo: "me/files", model: "new/model" },
      agent("b", 1000),
    ]);
    const first = rowsOf([answer(1, 100, "", "same", "feedback")]);
    const report = result(2, 200, "same");
    const details = {
      kind: "missing",
      surface: "file picker",
      note: "The picker reset to the first page.",
      target: "runner",
    };
    const model = report.model.map((message) => ({ ...message, toolName: "feedback", details }));
    const page = { ...rowsOf([{ ...report, model }]), through: 2 };
    store.add("a", { ...first, through: 1 }, 500);
    store.add("a", page, 500);
    store.add("a", page, 501);
    store.add("b", page, 501);
    expect(
      sql
        .exec("SELECT agent_id, kind, repo, model, context_tokens FROM feedback ORDER BY agent_id")
        .toArray(),
    ).toEqual([
      {
        agent_id: "a",
        kind: "missing",
        repo: "me/files",
        model: "anthropic/claude",
        context_tokens: 170,
      },
      { agent_id: "b", kind: "missing", repo: null, model: null, context_tokens: null },
    ]);
  });

  it("keeps the snags reported while the tool was called papercut", () => {
    const sql = nodeSql();
    sql.exec(`CREATE TABLE papercut_results (agent_id TEXT NOT NULL, entry INTEGER NOT NULL, seq INTEGER NOT NULL,
      details TEXT NOT NULL, PRIMARY KEY (agent_id, entry, seq))`);
    sql.exec(
      "CREATE VIEW papercuts AS SELECT * FROM papercut_results JOIN messages USING (agent_id)",
    );
    sql.exec(
      `INSERT INTO papercut_results VALUES ('a', 2, 0, '{"surface":"gh","note":"Asked twice."}')`,
    );
    const store = new SessionStore(sql);
    new SessionStore(sql);
    store.setAgents([agent("a", 1000)]);
    const page = rowsOf([answer(1, 100, "", "c1", "papercut"), result(2, 200, "c1")]);
    store.add("a", { ...page, through: 2 }, 500);
    expect(sql.exec("SELECT kind, surface, note, model FROM feedback").toArray()).toEqual([
      { kind: "snag", surface: "gh", note: "Asked twice.", model: "anthropic/claude" },
    ]);
  });

  it("makes a turn of each message an agent got, until the next", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    store.add(
      "a",
      {
        ...rowsOf([
          said(1, 1000, "Count"),
          answer(2, 2000, "Counting", "c1"),
          result(3, 4000, "c1"),
          answer(4, 9000, "12 files"),
          said(5, 60_000, "news", "webhook"),
          answer(6, 61_000, "Noted"),
        ]),
        through: 6,
      },
      70_000,
    );
    expect(
      sql
        .exec(
          "SELECT first_entry, source, seconds, model_calls, tool_results, cost FROM turns ORDER BY first_entry",
        )
        .toArray(),
    ).toEqual([
      { first_entry: 1, source: "user", seconds: 8, model_calls: 2, tool_results: 1, cost: 1 },
      { first_entry: 5, source: "webhook", seconds: 1, model_calls: 1, tool_results: 0, cost: 0.5 },
    ]);
  });

  it("keeps the same turns as the view it replaced, however the messages arrive", () => {
    const view = `WITH starts AS (
        SELECT agent_id, entry, at, source, author,
          LEAD(entry) OVER (PARTITION BY agent_id ORDER BY entry, seq) AS next_entry
        FROM messages WHERE role = 'user')
      SELECT s.agent_id, s.entry AS first_entry, s.next_entry, s.source, s.author, s.at AS started_at,
        MAX(m.at) AS ended_at, (MAX(m.at) - s.at) / 1000.0 AS seconds,
        SUM(m.role = 'assistant') AS model_calls, SUM(m.role = 'tool_result') AS tool_results,
        COALESCE(SUM(m.cost), 0) AS cost
      FROM starts s JOIN messages m ON m.agent_id = s.agent_id AND m.entry >= s.entry
        AND (s.next_entry IS NULL OR m.entry < s.next_entry)
      GROUP BY s.agent_id, s.entry`;
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    const roles = ["user", "assistant", "tool_result"] as const;
    for (let trial = 0; trial < 60; trial += 1) {
      const sql = nodeSql();
      const store = new SessionStore(sql);
      for (const agentId of ["a", "b"]) {
        const rows = Array.from({ length: 1 + random(40) }, (_, i) => i).flatMap((entry) =>
          Array.from({ length: 1 + random(3) }, (_, seq) => {
            const role = roles[random(3)] ?? "user";
            return {
              entry,
              seq,
              kind: "k",
              at: random(9) === 0 ? null : entry * 1000 + seq * 10 + random(5),
              role,
              source: role === "user" ? (["user", "agent", null][random(3)] ?? null) : null,
              author: null,
              model: null,
              text: "t",
              inputTokens: null,
              outputTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
              cost: role === "assistant" && random(4) > 0 ? random(100) / 64 : null,
              stopReason: null,
              error: null,
              toolCallId: null,
              toolName: null,
              isError: null,
              durationMs: null,
            };
          }),
        );
        const shuffled = trial % 3 === 0 ? rows.toSorted(() => random(3) - 1) : rows;
        for (let at = 0; at < shuffled.length;) {
          const end = at + 1 + random(12);
          const again = random(4) === 0 ? Math.max(0, at - 3) : at;
          store.add(
            agentId,
            { messages: shuffled.slice(again, end), toolCalls: [], through: end },
            1,
          );
          at = end;
        }
      }
      const order = " ORDER BY agent_id, first_entry";
      expect(sql.exec(`SELECT * FROM turns${order}`).toArray()).toEqual(
        sql.exec(`SELECT * FROM (${view})${order}`).toArray(),
      );
    }
  });

  it("makes the turns table from the view's messages when it starts", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    store.add(
      "a",
      { ...rowsOf([said(1, 1000, "Count"), answer(2, 3000, "Done")]), through: 2 },
      5000,
    );
    sql.exec("DROP TABLE turns");
    sql.exec("CREATE VIEW turns AS SELECT 1 AS first_entry");
    const upgraded = new SessionStore(sql);
    expect(sql.exec("SELECT type FROM sqlite_master WHERE name = 'turns'").toArray()).toEqual([
      { type: "table" },
    ]);
    upgraded.add("a", { ...rowsOf([answer(3, 4000, "Also")]), through: 3 }, 6000);
    expect(sql.exec("SELECT first_entry, seconds, model_calls, cost FROM turns").toArray()).toEqual(
      [{ first_entry: 1, seconds: 3, model_calls: 2, cost: 1 }],
    );
  });

  it("moves tool calls into a table without a rowid, and recounts turns that an earlier release left behind", () => {
    const sql = nodeSql();
    sql.exec(`CREATE TABLE tool_calls (
      agent_id TEXT NOT NULL, entry INTEGER NOT NULL, call_id TEXT NOT NULL, name TEXT NOT NULL,
      arguments TEXT NOT NULL, at INTEGER, PRIMARY KEY (agent_id, entry, call_id))`);
    sql.exec("CREATE INDEX tool_calls_call ON tool_calls (agent_id, call_id)");
    const store = new SessionStore(sql);
    expect(sql.exec("SELECT COUNT(*) AS n FROM tool_calls").toArray()).toEqual([{ n: 0 }]);
    store.add(
      "a",
      { ...rowsOf([said(1, 1000, "Count"), answer(2, 2000, "Counting", "c1")]), through: 2 },
      5000,
    );
    sql.exec("ALTER TABLE tool_calls RENAME TO kept");
    sql.exec(`CREATE TABLE tool_calls (
      agent_id TEXT NOT NULL, entry INTEGER NOT NULL, call_id TEXT NOT NULL, name TEXT NOT NULL,
      arguments TEXT NOT NULL, at INTEGER, PRIMARY KEY (agent_id, entry, call_id))`);
    sql.exec("INSERT INTO tool_calls SELECT * FROM kept");
    sql.exec("DROP TABLE kept");
    sql.exec(`INSERT INTO messages (agent_id, entry, seq, kind, at, role, text, cost)
      VALUES ('a', 3, 0, 'pi.assistant', 9000, 'assistant', 'Done', 0.5)`);
    sql.exec("UPDATE sync SET through = 3");
    new SessionStore(sql);
    expect(
      sql
        .exec(
          "SELECT sql LIKE '%WITHOUT ROWID' AS keyed FROM sqlite_master WHERE name = 'tool_calls'",
        )
        .toArray(),
    ).toEqual([{ keyed: 1 }]);
    expect(sql.exec("SELECT agent_id, entry, call_id, name FROM tool_calls").toArray()).toEqual([
      { agent_id: "a", entry: 2, call_id: "c1", name: "bash" },
    ]);
    expect(sql.exec("SELECT COUNT(*) AS n FROM feedback").toArray()).toEqual([{ n: 0 }]);
    expect(sql.exec("SELECT seconds, model_calls, cost FROM turns").toArray()).toEqual([
      { seconds: 8, model_calls: 2, cost: 1 },
    ]);
  });

  it("prints a result as a table and reads one back from JSON", () => {
    const table = parseQueryResult(
      JSON.parse(
        String.raw`{"columns":["a","b"],"rows":[[1,"x\ty\nz"],[null,"long text"]],"truncated":true}`,
      ),
    );
    expect(asTable(table, 4)).toBe(
      "a\tb\n1\tx y\\…\nNULL\tlong…\n(more rows; add LIMIT or narrow the query)",
    );
    expect(() => parseQueryResult({ columns: ["a"], rows: [[{}]] })).toThrow("not a query result");
  });
});

it("keeps what happened to an agent's sandbox, to query beside what the agent did", () => {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  const usage = { peakAnon: 900, anon: 300, file: 5000, oomKills: 0, diskUsed: 4000 };
  store.addSandboxEvent("a1", 10, { event: "sandbox_usage", instance: "small", ...usage });
  store.addSandboxEvent("a1", 20, { event: "sandbox_stopped", instance: "small", why: "idle" });
  const rows = sql
    .exec(
      `SELECT agent_id, at, event, instance, json_extract(details, '$.peakAnon') AS peak,
         json_extract(details, '$.why') AS why FROM sandbox_events ORDER BY at`,
    )
    .toArray();
  expect(rows).toEqual([
    { agent_id: "a1", at: 10, event: "usage", instance: "small", peak: 900, why: null },
    { agent_id: "a1", at: 20, event: "stopped", instance: "small", peak: null, why: "idle" },
  ]);
});

it("counts only new E2B allocation per run across daily and monthly boundaries", () => {
  const store = new SessionStore(nodeSql());
  const first = Date.parse("2027-01-01");
  const startedAt = first - 100;
  const usage = {
    event: "sandbox_usage",
    instance: "e2b",
    startedAt,
    peakAnon: 0,
    anon: 0,
    file: 0,
    oomKills: 0,
    diskUsed: 0,
  } as const;
  store.addSandboxEvent("a", first, { ...usage, allocationUsd: 3 });
  store.addSandboxEvent("a", first - 10, { ...usage, allocationUsd: 2 });
  store.addSandboxEvent("b", first, { ...usage, allocationUsd: 5 });
  store.addSandboxEvent("a", first + 10, { ...usage, allocationUsd: 4 });
  store.addSandboxEvent("a", first + 20, {
    event: "sandbox_stopped",
    instance: "e2b",
    startedAt,
    why: "idle",
    allocationUsd: 4,
  });
  store.addSandboxEvent("a", first + 30, { ...usage, startedAt: first + 25, allocationUsd: 1 });
  store.addSandboxEvent("a", first + 31, { ...usage, instance: "small", allocationUsd: 50 });
  store.addSandboxEvent("b", first + 86_400_000, { ...usage, allocationUsd: 4 });
  store.addSandboxEvent("b", first + 2 * 86_400_000, { ...usage, allocationUsd: 7 });
  expect(store.e2bCosts("2026-12").rows).toEqual([{ day: "2026-12-31", agentId: "a", cost: 2 }]);
  const january = store.e2bCosts("2027-01");
  expect(january.months.sort()).toEqual(["2026-12", "2027-01"]);
  expect(january.rows).toEqual([
    { day: "2027-01-01", agentId: "a", cost: 3 },
    { day: "2027-01-01", agentId: "b", cost: 5 },
    { day: "2027-01-03", agentId: "b", cost: 2 },
  ]);
  expect(store.e2bCosts("2027-02").rows).toEqual([]);
});

it("lists what an agent's first request held, a row for each part with the provider's count", () => {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  store.keepStartingContext("a1", {
    at: 10,
    model: "antigravity/gemini-4-neon",
    counted: "Gemini heuristic",
    pictures: 0,
    measured: 5000,
    parts: [
      { kind: "platform", name: "preamble", chars: 4000, tokens: 1000 },
      { kind: "tools", name: "mcp_cloud_plan", chars: 620, tokens: 200 },
      { kind: "cli", name: "Antigravity CLI", chars: 0, tokens: 3800, byDifference: true },
    ],
  });
  expect(sql.exec("SELECT 1 FROM sandbox_events").toArray()).toEqual([]);
  expect(sql.exec("SELECT * FROM context_parts ORDER BY tokens").toArray()).toEqual(
    [
      { kind: "tools", name: "mcp_cloud_plan", chars: 620, tokens: 200, by_difference: 0 },
      { kind: "platform", name: "preamble", chars: 4000, tokens: 1000, by_difference: 0 },
      { kind: "cli", name: "Antigravity CLI", chars: 0, tokens: 3800, by_difference: 1 },
    ].map((part) => ({
      agent_id: "a1",
      at: 10,
      model: "antigravity/gemini-4-neon",
      ...part,
      measured: 5000,
    })),
  );
});

it("carries busy agents and failed copies across empty deltas and retries the last page after a restart", () => {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  const page = { messages: [], toolCalls: [], through: 1, complete: true };
  const rows = Array.from({ length: 906 }, (_, i) => agent(String(i), 10));
  store.setAgents(rows);
  for (const { id } of store.behind(rows)) {
    store.add(id, page, 20);
  }
  const changed = [agent("10", 30, "running"), agent("22", 30)];
  store.setAgents(changed);
  expect(store.behind(changed, false)).toEqual([
    { id: "10", through: 1 },
    { id: "22", through: 1 },
  ]);
  store.add("10", { ...page, through: 2 }, 40);
  store.add("22", { ...page, through: 51, complete: false }, 40);
  const stillDue = [
    { id: "10", through: 2 },
    { id: "22", through: 51 },
  ];
  expect(store.behind([], false)).toEqual(stillDue);
  const changes = () => sql.exec("SELECT total_changes() AS n").toArray();
  const before = changes();
  store.add("10", { ...page, through: 2 }, 41);
  expect(changes()).toEqual(before);
  const fresh = new SessionStore(sql);
  expect(fresh.behind(rows)).toEqual(stillDue);
  fresh.add("22", { ...page, through: 53 }, 42);
  expect(fresh.behind([agent("10", 50)], false)).toEqual([{ id: "10", through: 2 }]);
  fresh.add("10", { ...page, through: 3 }, 55);
  expect(fresh.behind([], false)).toEqual([]);
  expect(new SessionStore(sql).behind(rows)).toEqual([]);
});

it("reads just the user's turns for a history of prompts", () => {
  const sql = nodeSql();
  new SessionStore(sql);
  const plan = sql
    .exec<{ detail: string }>(
      "EXPLAIN QUERY PLAN SELECT text FROM messages WHERE role='user' AND source='user' AND at<=100 ORDER BY at",
    )
    .toArray();
  expect(plan[0]?.detail).toContain("messages_user");
});

const batchOf = (events: Array<unknown>, more = {}) =>
  parseAppBatch(
    JSON.stringify({ visit: "v1", n: 0, device: "ios-1", build: "page.js", events, ...more }),
  );

describe("what happened in the page", () => {
  it("keeps a batch once, a row for each event, for 30 days", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    const batch = batchOf([
      [1000, "odd", "/new", { what: "keyboard as high as the screen", left: -62 }],
      [1001, "put away", "/new"],
    ]);
    if (batch === undefined) {
      throw new Error("The batch was not read");
    }
    store.addAppBatch(batch, "r1", 2000);
    store.addAppBatch(batch, "r1", 2100);
    const query = "SELECT at, kind, details ->> 'left' AS room, visit, release FROM app_events";
    expect(sql.exec(query).toArray()).toEqual([
      { at: 1000, kind: "odd", room: -62, visit: "v1", release: "r1" },
      { at: 1001, kind: "put away", room: null, visit: "v1", release: "r1" },
    ]);
    store.addAppBatch({ ...batch, n: 1 }, "r1", 2000 + 31 * 24 * 60 * 60 * 1000);
    expect(sql.exec("SELECT DISTINCT received_at FROM app_events").toArray()).toHaveLength(1);
  });

  it("tells how the page was used, from visits whose recorder names what is pressed", () => {
    const store = new SessionStore(nodeSql());
    const visitOf = (visit: string, opened: { names?: true }) => {
      const pressed = { control: `${visit}/Card Archive`, on: "button" };
      for (const [n, events] of [
        [[1000, "opened", "/", opened]],
        [[3000, "tapped", "/", pressed]],
      ].entries()) {
        const batch = batchOf(events, { visit, n });
        if (batch !== undefined) {
          store.addAppBatch(batch, "r1", 4000);
        }
      }
    };
    visitOf("before", {});
    visitOf("named", { names: true });
    const text = store.pageUse({ from: 1, to: 5000 });
    expect(text).toContain("named/Card Archive @ threads: 1×");
    expect(text).not.toContain("before/Card");
  });

  it("refuses what is no batch, and leaves out what is no event", () => {
    expect(parseAppBatch("no")).toBeUndefined();
    expect(batchOf([], { visit: 1 })).toBeUndefined();
    expect(batchOf(["x", [1, 2, "/"], [1, "went", "/"]])?.events).toEqual([[1, "went", "/"]]);
  });
});

describe("sandbox provider trial", () => {
  it("clips the union of turns for each trial agent, including agents without sandboxes", () => {
    const store = new SessionStore(nodeSql());
    const turns = rowsOf([
      said(1, 0, "start"),
      answer(2, 50, "done"),
      said(3, 15, "nested"),
      answer(4, 20, "done"),
      said(5, 30, "overlap"),
      answer(6, 60, "done"),
      said(7, 70, "separate"),
      answer(8, 100, "done"),
    ]);
    for (const id of ["a", "b", "other"]) {
      store.add(id, { ...turns, through: 8 }, 110);
    }
    expect(store.trialMetrics(10, 90, ["a", "b", "empty"]).active).toEqual([
      { agentId: "a", activeMs: 70 },
      { agentId: "b", activeMs: 70 },
      { agentId: "empty", activeMs: 0 },
    ]);
  });

  it("includes active work begun before the window, without reviving stopped machines", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    for (const id of ["awake", "asleep"]) {
      const text = rowsOf([said(1, 0, "started"), answer(2, 50, "done")]);
      store.add(id, { ...text, through: 2 }, 50);
      sql.exec("INSERT INTO sandbox_events VALUES (?, 1, 'started', 'e2b', '{}')", id);
    }
    sql.exec("INSERT INTO sandbox_events VALUES ('asleep', 8, 'stopped', 'e2b', '{}')");
    sql.exec("INSERT INTO sandbox_events VALUES ('idle', 18, 'starting', 'sailbox', '{}')");
    sql.exec("INSERT INTO sandbox_events VALUES ('later', 60, 'starting', 'sailbox', '{}')");
    const window = store.trialMetrics(10, 60);
    expect(window.active).toEqual([
      { agentId: "asleep", activeMs: 40 },
      { agentId: "awake", activeMs: 40 },
      { agentId: "idle", activeMs: 0 },
    ]);
    expect(window.carryIn).toEqual([{ agentId: "awake", provider: "e2b" }]);
  });

  it("keeps previous VM IDs and lifetime first starts while restricting event fields and dates", () => {
    const sql = nodeSql();
    const store = new SessionStore(sql);
    const add = (id: string, at: number, event: string, details: Record<string, string | number>) =>
      sql.exec(
        "INSERT INTO sandbox_events VALUES (?, ?, ?, 'small', ?)",
        id,
        at,
        event,
        JSON.stringify(details),
      );
    add("a", 5, "started", { provider: "e2b", machineId: "old" });
    add("a", 10, "started", {
      provider: "sailbox",
      machineId: "current",
      startedAt: 9,
      totalMs: 1,
      from: "image",
      extra: "private",
    });
    add("b", 11, "failed", { provider: "e2b", stage: "setup", machineId: "new", error: "private" });
    add("b", 12, "started", {});
    add("b", 12, "started", {});
    add("b", 13, "fallback", { feature: "routing", extra: "private" });
    add("other", 13, "started", { provider: "e2b", machineId: "excluded" });
    add("a", 14, "started", { provider: "e2b", machineId: "next" });
    const report = store.trialMetrics(10, 14, ["a", "b"]);
    expect(report.events).toEqual([
      {
        agentId: "a",
        at: 10,
        event: "started",
        provider: "sailbox",
        first: false,
        machineId: "current",
        startedAt: 9,
        totalMs: 1,
        from: "image",
      },
      { agentId: "b", at: 11, event: "failed", provider: "e2b", stage: "setup", machineId: "new" },
      { agentId: "b", at: 12, event: "started", provider: "cloudflare", first: true },
      { agentId: "b", at: 12, event: "started", provider: "cloudflare", first: false },
      { agentId: "b", at: 13, event: "fallback", provider: "cloudflare", feature: "routing" },
    ]);
    expect(report.e2bIds).toEqual([
      { agentId: "a", machineId: "old" },
      { agentId: "b", machineId: "new" },
    ]);
  });

  it("matches reused call IDs, returns only foreground suite names and timings, and skips clipped input", () => {
    const store = new SessionStore(nodeSql());
    const commands = [
      "npm test -- private",
      "npm run check > private 2>&1",
      "npm run check && npm test",
      "npm run test:offline",
      "npm run test:ui &",
      "npm test 2>&1 & echo done",
      "npm run test:loads; echo done",
      "echo npm test",
      "npm run test:private",
      "clipped",
      "npm test",
    ];
    const page = rowsOf(
      commands.flatMap((_, i) => [
        answer(2 * i + 1, 9 + i, "", "id"),
        result(2 * i + 2, 10 + i, "id"),
      ]),
    );
    for (const [i, call] of page.toolCalls.entries()) {
      if (i !== 9) {
        call.arguments = JSON.stringify({ command: commands[i] });
      } else {
        call.arguments = '{"command":"npm test …';
      }
    }
    for (const row of page.messages) {
      if (row.entry === 4) {
        row.isError = 1;
      }
    }
    for (const id of ["a", "other"]) {
      store.add(id, { ...page, through: 22 }, 30);
    }
    expect(store.trialMetrics(10, 20, ["a"]).tests).toEqual([
      { agentId: "a", at: 10, command: "npm test", ms: 300, failed: false },
      { agentId: "a", at: 11, command: "npm run check", ms: 300, failed: true },
      { agentId: "a", at: 12, command: "npm run check && npm test", ms: 300, failed: false },
      { agentId: "a", at: 13, command: "npm run test:offline", ms: 300, failed: false },
    ]);
  });
});

it("counts the hours agents worked and what idle sandboxes cost each day", () => {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  const first = Date.parse("2027-01-01");
  const hour = 3_600_000;
  const say = (agent: string, entry: number, at: number) =>
    sql.exec(
      `INSERT INTO messages (agent_id, entry, seq, kind, at, role, text) VALUES (?, ?, 0, 'message', ?, 'user', 'x')`,
      agent,
      entry,
      at,
    );
  say("a", 1, first + 10);
  say("a", 2, first + 20);
  say("a", 3, first + hour);
  say("b", 1, first + 30);
  say("b", 2, first + 86_400_000);
  const usage = {
    event: "sandbox_usage",
    instance: "medium",
    peakAnon: 0,
    anon: 0,
    file: 0,
    oomKills: 0,
    diskUsed: 0,
  } as const;
  // A spell from the day before counts only what it added on the 1st.
  const startedAt = first - hour;
  const idle = (usd: number, programs: number, busy = 0) => ({
    startedAt,
    allocationUsd: 10,
    idleUsd: usd,
    idleMs: { programs, busy },
  });
  store.addSandboxEvent("a", first - 10, { ...usage, ...idle(0.5, 1000) });
  store.addSandboxEvent("a", first + 5 * hour, { ...usage, ...idle(2, 4000) });
  store.addSandboxEvent("c", first + 6 * hour, {
    event: "sandbox_stopped",
    instance: "medium",
    why: "idle",
    startedAt: first,
    allocationUsd: 1,
    idleUsd: 0.25,
    idleMs: { programs: 10, busy: 500 },
  });
  store.addSandboxEvent("d", first + 7 * hour, { ...usage, startedAt: first, allocationUsd: 3 });
  expect(store.costActivity("2027-01-01", "2027-01-02")).toEqual([
    {
      day: "2027-01-01",
      agentHours: 3,
      idle: [
        { agentId: "a", usd: 1.5, why: "programs" },
        { agentId: "c", usd: 0.25, why: "busy" },
      ],
    },
    { day: "2027-01-02", agentHours: 1, idle: [] },
  ]);
});
