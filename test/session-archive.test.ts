import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vite-plus/test";
import {
  ARCHIVE_PY,
  archiveKey,
  gzipLines,
  monthsIn,
  partOf,
  WHOLE_TABLES,
} from "../src/session-archive.ts";
import { exportLines, wholeTexts } from "../src/session-export.ts";
import type { FetchTexts } from "../src/session-export.ts";
import { archiveBefore, rowsOf, SessionStore, trimBefore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOV = Date.parse("2026-11-10T12:00:00Z");
const DEC = Date.parse("2026-12-02T12:00:00Z");
const NOW = Date.parse("2027-01-20T12:00:00Z");
const long = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

const said = (id: number, at: number, text: string) => ({
  id,
  kind: "cloud.message",
  data: { source: "user", author: "ada" },
  model: [{ role: "user" as const, content: text, timestamp: at }],
});

const answer = (id: number, at: number, call: string) => ({
  id,
  kind: "pi.assistant",
  model: [
    {
      role: "assistant" as const,
      content: [
        { type: "toolCall" as const, id: call, name: "bash", arguments: { command: "ls" } },
      ],
      api: "anthropic-messages" as const,
      provider: "anthropic",
      model: "claude",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
      },
      stopReason: "toolUse" as const,
      timestamp: at,
    },
  ],
});

const result = (id: number, at: number, call: string, text: string) => ({
  id,
  kind: "pi.tool",
  model: [
    {
      role: "toolResult" as const,
      toolCallId: call,
      toolName: "bash",
      content: [{ type: "text" as const, text }],
      isError: false,
      timestamp: at,
    },
  ],
});

const big = long(3000);

function filled() {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  store.setAgents([
    {
      id: "a",
      name: "Agent a",
      task: "Count",
      model: "anthropic/claude",
      status: "idle",
      createdAt: 0,
      updatedAt: NOW,
      usageCost: 1,
      sandbox: true,
    },
  ]);
  store.add(
    "a",
    {
      ...rowsOf([
        said(1, NOV, "Count the files"),
        answer(2, NOV + 1000, "c1"),
        result(3, NOV + 2000, "c1", big),
        said(4, DEC, "And again"),
        answer(5, DEC + 1000, "c2"),
        result(6, DEC + 2000, "c2", "12"),
        said(7, NOW - DAY, "Today"),
      ]),
      through: 7,
    },
    NOW,
  );
  const due = store.dueForTrim(trimBefore(NOW), 1000);
  if (due.through !== undefined) {
    store.trim(due.due, due.through);
  }
  const transcript: FetchTexts = async (_agent, refs) => refs.map(() => big);
  return { sql, store, transcript };
}

it("names archive objects by table, month and first row, and reads month ranges", () => {
  const key = archiveKey("ada", "messages", "2026-11", { at: NOV, rowid: 3 });
  expect(key).toBe(`sessions-archive/ada/messages/2026-11/00${NOV}-3.jsonl.gz`);
  expect(partOf(key)).toEqual({ table: "messages", month: "2026-11" });
  expect(partOf("sessions-archive/ada/other/2026-11/x.jsonl.gz")).toBeUndefined();
  const range = monthsIn("2026-10..2026-12");
  expect(["2026-09", "2026-10", "2026-12", "2027-01"].map((month) => range?.(month))).toEqual([
    false,
    true,
    true,
    false,
  ]);
  expect(monthsIn("2026-11")?.("2026-11")).toBe(true);
  expect(monthsIn("all")?.("1999-01")).toBe(true);
  expect(monthsIn("last week")).toBeUndefined();
  expect(archiveBefore(NOW, 1e9)).toBe(NOW - 28 * DAY);
  expect(archiveBefore(NOW, 7e9)).toBe(NOW);
});

it("moves the oldest month's messages with their tool calls, then the next month, and keeps turns", () => {
  const { sql, store } = filled();
  const before = archiveBefore(NOW, 0);
  const first = store.dueForArchive(before, 1_000_000);
  expect(first?.month).toBe("2026-11");
  expect(first?.messages.rows).toHaveLength(3);
  expect(first?.toolCalls.rows).toHaveLength(1);
  if (first === undefined) {
    throw new Error("Nothing was due");
  }
  store.forgetArchived(first);
  const second = store.dueForArchive(before, 1_000_000);
  expect(second?.month).toBe("2026-12");
  if (second === undefined) {
    throw new Error("Nothing was due");
  }
  store.forgetArchived(second);
  expect(store.dueForArchive(before, 1_000_000)).toBeUndefined();
  expect(sql.exec("SELECT entry FROM messages").toArray()).toEqual([{ entry: 7 }]);
  expect(sql.exec("SELECT COUNT(*) AS n FROM tool_calls").toArray()).toEqual([{ n: 0 }]);
  expect(sql.exec("SELECT first_entry FROM turns ORDER BY first_entry").toArray()).toEqual([
    { first_entry: 1 },
    { first_entry: 4 },
    { first_entry: 7 },
  ]);
  store.add("a", { ...rowsOf([said(6, DEC + 3000, "late")]), through: 7 }, NOW);
  expect(sql.exec("SELECT first_entry FROM turns ORDER BY first_entry").toArray()).toEqual([
    { first_entry: 1 },
    { first_entry: 4 },
    { first_entry: 7 },
  ]);
});

it("runs the same SQL on archived months and the tables kept whole, on the agent's machine", async () => {
  const { store, transcript } = filled();
  const folder = mkdtempSync(join(tmpdir(), "sessions-archive-"));
  const chunks: Array<{ key: string; etag: string; table: string; path: string }> = [];
  for (;;) {
    const batch = store.dueForArchive(archiveBefore(NOW, 0), 1_000_000);
    if (batch === undefined) {
      break;
    }
    const { rows } = await wholeTexts(batch.messages.rows, transcript, Infinity);
    for (const [table, page] of [
      ["tool_calls", batch.toolCalls],
      ["messages", { ...batch.messages, rows }],
    ] as const) {
      const key = archiveKey("ada", table, batch.month, batch.first);
      const path = join(folder, key.replaceAll("/", "_"));
      writeFileSync(path, new Uint8Array(await gzipLines(page)));
      chunks.push({ key, etag: "e1", table, path });
    }
    store.forgetArchived(batch);
  }
  const lines = gunzipSync(readFileSync(chunks[1]?.path ?? ""))
    .toString()
    .trim()
    .split("\n");
  expect(JSON.parse(lines[2] ?? "{}")).toMatchObject({ entry: 3, role: "tool_result", text: big });
  const schema = store.exportSchema();
  let whole = "";
  await exportLines(
    {
      schema: async () =>
        schema.filter(({ name, type }) => type === "table" && WHOLE_TABLES.includes(name)),
      page: async (table, after) => store.exportPage(table, after, 1_000_000),
    },
    async (line) => {
      whole += line.startsWith('{"schema"') ? "" : line;
    },
  );
  mkdirSync(join(folder, "db"));
  const files = {
    script: join(folder, "archive.py"),
    db: join(folder, "db", "archive.db"),
    spec: join(folder, "load.json"),
    whole: join(folder, "whole.jsonl"),
    sql: join(folder, "query.sql"),
    result: join(folder, "result.json"),
  };
  writeFileSync(files.script, ARCHIVE_PY);
  writeFileSync(files.whole, whole);
  writeFileSync(
    files.spec,
    JSON.stringify({ schema, whole: WHOLE_TABLES, wholeRows: files.whole, chunks }),
  );
  const python = (...args: Array<string>) => {
    const ran = spawnSync("python3", [files.script, ...args]);
    expect(ran.stderr.toString()).toBe("");
    return ran.stdout.toString();
  };
  python("load", files.db, files.spec);
  python("load", files.db, files.spec);
  expect(JSON.parse(python("loaded", files.db))).toHaveProperty(chunks[0]?.key ?? "", "e1");
  writeFileSync(
    files.sql,
    `SELECT strftime('%Y-%m', m.at / 1000, 'unixepoch') AS month, a.name, COUNT(*) AS n,
       SUM(json_extract(c.arguments, '$.command') = 'ls') AS ls, MAX(length(m.text)) AS longest,
       (SELECT COUNT(*) FROM turns) AS turns
     FROM messages m JOIN agents a USING (agent_id)
     LEFT JOIN tool_calls c ON c.agent_id = m.agent_id AND c.call_id = m.tool_call_id
     WHERE m.text LIKE '%line 2999%' OR m.role = 'user' GROUP BY month ORDER BY month`,
  );
  python("query", files.db, files.sql, files.result);
  expect(JSON.parse(readFileSync(files.result, "utf8"))).toEqual({
    columns: ["month", "name", "n", "ls", "longest", "turns"],
    rows: [
      ["2026-11", "Agent a", 2, 1, big.length, 3],
      ["2026-12", "Agent a", 1, null, 9, 3],
    ],
    truncated: false,
  });
});
