import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { gunzip, gzip } from "../src/gzip.ts";
import { exportLines, LOADER, openCells, openPage, packTexts } from "../src/session-export.ts";
import { compressBefore, keptOf, rowsOf, SessionStore } from "../src/sessions.ts";
import { nodeSql } from "./node-sql.ts";

const DAY = 24 * 60 * 60 * 1000;
const long = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");

const said = (id: number, at: number, text: string) => ({
  id,
  kind: "cloud.message",
  data: { source: "user", author: "ada" },
  model: [{ role: "user" as const, content: text, timestamp: at }],
});

const result = (id: number, at: number, text: string) => ({
  id,
  kind: "pi.tool",
  model: [
    {
      role: "toolResult" as const,
      toolCallId: `c${id}`,
      toolName: "bash",
      content: [{ type: "text" as const, text }],
      isError: false,
      timestamp: at,
    },
  ],
});

function filled() {
  const sql = nodeSql();
  const store = new SessionStore(sql);
  const now = 40 * DAY;
  const texts = { old: long(2000), short: "ok", recent: long(3000), said: long(2000) };
  store.add(
    "a",
    {
      ...rowsOf([
        said(1, DAY, texts.said),
        result(2, 2 * DAY, texts.old),
        result(3, 2 * DAY, texts.short),
        result(4, 39 * DAY, texts.recent),
      ]),
      through: 4,
    },
    now,
  );
  return { sql, store, now, texts };
}

it("compresses long tool results once they are old, keeping their start and end and every byte", async () => {
  const { sql, store, now, texts } = filled();
  const before = compressBefore(now, 1000);
  const { due, through } = store.dueForCompression(before, 1_000_000);
  expect(due.map(({ text }) => text)).toEqual([texts.old]);
  if (through === undefined) {
    throw new Error("Nothing was looked at");
  }
  store.compress(await packTexts(due), through);
  const rows = sql
    .exec<{ entry: number; text: string; text_gz: ArrayBuffer | null }>(
      "SELECT entry, text, text_gz FROM messages ORDER BY entry",
    )
    .toArray();
  expect(rows.map(({ entry, text_gz }) => [entry, text_gz === null])).toEqual([
    [1, true],
    [2, false],
    [3, true],
    [4, true],
  ]);
  const packed = rows[1];
  expect(packed?.text).toBe(keptOf(texts.old));
  expect(packed?.text.startsWith("line 0\nline 1\n")).toBe(true);
  expect(packed?.text.endsWith("line 1999")).toBe(true);
  expect(packed?.text_gz && (await gunzip(packed.text_gz))).toBe(texts.old);
  expect(store.dueForCompression(before, 1_000_000).due).toEqual([]);
  expect(sql.exec("SELECT model_calls, tool_results FROM turns").toArray()).toEqual([
    { model_calls: 0, tool_results: 3 },
  ]);
  expect(compressBefore(now, 7e9)).toBeGreaterThan(before);
});

it("stops at its budget and goes on from there next time", async () => {
  const { store, now } = filled();
  store.add(
    "b",
    { ...rowsOf([result(1, DAY, long(1000)), result(2, DAY, long(1000))]), through: 2 },
    now,
  );
  const before = compressBefore(now, 0);
  const first = store.dueForCompression(before, 10);
  expect(first.due).toHaveLength(1);
  if (first.through === undefined) {
    throw new Error("Nothing was looked at");
  }
  store.compress(await packTexts(first.due), first.through);
  const second = store.dueForCompression(before, 1_000_000);
  expect(second.due).toHaveLength(2);
  expect(second.due.map(({ rowid }) => rowid)).not.toContain(first.due[0]?.rowid);
});

it("shows compressed text in an answer, within a budget, and other bytes by their size", async () => {
  const packed = await gzip("whole text");
  const opened = await openCells([[1, packed, new ArrayBuffer(3), null]], 100);
  expect(opened).toEqual([[1, "whole text", "[3 bytes]", null]]);
  expect(await openCells([[packed], [packed]], 5)).toEqual([
    ["whole text"],
    [expect.stringMatching(/bytes of gzip/)],
  ]);
});

it("exports the whole database with every text whole, which Python builds into SQLite", async () => {
  const { sql, store, now, texts } = filled();
  const due = store.dueForCompression(compressBefore(now, 0), 1_000_000);
  if (due.through === undefined) {
    throw new Error("Nothing was looked at");
  }
  store.compress(await packTexts(due.due), due.through);
  sql.exec(
    "INSERT INTO tool_calls (agent_id, entry, call_id, name, arguments, at) VALUES ('a', 1, 'x', 'bash', '{}', 1)",
  );
  let lines = "";
  const counts = await exportLines(
    {
      schema: async () => store.exportSchema(),
      page: async (table, after) => openPage(store.exportPage(table, after, 3000)),
    },
    async (line) => {
      lines += line;
    },
  );
  expect(counts).toMatchObject({ messages: 4, tool_calls: 1, turns: 1 });
  const folder = mkdtempSync(join(tmpdir(), "sessions-export-"));
  writeFileSync(join(folder, "s.jsonl"), lines);
  writeFileSync(join(folder, "load.py"), LOADER);
  const built = spawnSync("python3", [
    join(folder, "load.py"),
    join(folder, "s.jsonl"),
    join(folder, "s.db"),
  ]);
  expect(built.stderr.toString()).toBe("");
  const copy = new DatabaseSync(join(folder, "s.db"));
  expect(
    copy
      .prepare("SELECT text FROM messages ORDER BY entry")
      .all()
      .map(({ text }) => text),
  ).toEqual([texts.said, texts.old, texts.short, texts.recent]);
  expect(
    copy.prepare("SELECT COUNT(*) AS n FROM messages WHERE text_gz IS NOT NULL").get(),
  ).toEqual({ n: 0 });
  expect(
    copy
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('messages_agent_at', 'feedback', 'sync', 'compression') ORDER BY name",
      )
      .all()
      .map(({ name }) => name),
  ).toEqual(["feedback", "messages_agent_at"]);
  expect(copy.prepare("SELECT COUNT(*) AS n FROM turns").get()).toEqual({ n: 1 });
  const left = sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .toArray()
    .map(({ name }) => name)
    .filter((name) => !store.exportSchema().some((made) => made.name === name));
  expect(left.toSorted((a, b) => a.localeCompare(b))).toEqual(["compression", "sync"]);
});
