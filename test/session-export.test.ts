import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { exportLines, inParallel, LOADER, wholeTexts } from "../src/session-export.ts";
import type { FetchTexts } from "../src/session-export.ts";
import { keptOf, refIn, rowsOf, SessionStore, trimBefore } from "../src/sessions.ts";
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

const failing: FetchTexts = async () => {
  throw new Error("The Durable Object is overloaded");
};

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
  const transcript: FetchTexts = async (agentId, refs) =>
    refs.map(({ entry }) => (agentId === "a" && entry === 2 ? texts.old : null));
  return { sql, store, now, texts, transcript };
}

function trimAll(store: SessionStore, now: number) {
  const { due, through } = store.dueForTrim(trimBefore(now), 1000);
  if (through !== undefined) {
    store.trim(due, through);
  }
  return due;
}

it("keeps the start and end of long tool results once they are 7 days old, and where the whole text is", () => {
  const { sql, store, now, texts } = filled();
  expect(trimAll(store, now)).toHaveLength(1);
  const rows = sql
    .exec<{ entry: number; text: string }>("SELECT entry, text FROM messages ORDER BY entry")
    .toArray();
  expect(rows.map(({ text }) => text)).toEqual([
    texts.said,
    keptOf(texts.old, { agentId: "a", entry: 2, seq: 0 }),
    texts.short,
    texts.recent,
  ]);
  const kept = rows[1]?.text ?? "";
  expect(kept.startsWith("line 0\nline 1\n")).toBe(true);
  expect(kept.endsWith("line 1999")).toBe(true);
  expect(kept).toContain(
    `[${texts.old.length} characters in all; the whole text is in the transcript of agent a, entry 2, message 0]`,
  );
  expect(refIn(kept)).toEqual({ agentId: "a", entry: 2, seq: 0 });
  expect(trimAll(store, now)).toEqual([]);
  expect(sql.exec("SELECT model_calls, tool_results FROM turns").toArray()).toEqual([
    { model_calls: 0, tool_results: 3 },
  ]);
});

it("trims at most so many at a time and goes on from there next time", () => {
  const { store, now } = filled();
  store.add(
    "b",
    { ...rowsOf([result(1, DAY, long(1000)), result(2, DAY, long(1000))]), through: 2 },
    now,
  );
  const first = store.dueForTrim(trimBefore(now), 1);
  expect(first.due).toHaveLength(1);
  if (first.through === undefined) {
    throw new Error("Nothing was looked at");
  }
  store.trim(first.due, first.through);
  const second = store.dueForTrim(trimBefore(now), 1000);
  expect(second.due).toHaveLength(2);
  expect(second.due).not.toContain(first.due[0]);
});

it("fetches a trimmed text whole from its agent wherever an answer shows it, within a budget", async () => {
  const { store, now, texts, transcript } = filled();
  trimAll(store, now);
  const kept = keptOf(texts.old, { agentId: "a", entry: 2, seq: 0 });
  expect(await wholeTexts([[1, kept, `x ${kept}`, kept.slice(0, 650)]], transcript, 10)).toEqual({
    rows: [[1, texts.old, `x ${texts.old}`, kept.slice(0, 650)]],
    notFetched: 0,
  });
  expect(await wholeTexts([[kept], [kept]], transcript, 1)).toEqual({
    rows: [[texts.old], [kept]],
    notFetched: 1,
  });
  const gone = keptOf(texts.old, { agentId: "gone", entry: 2, seq: 0 });
  expect(await wholeTexts([[gone]], transcript, 10)).toEqual({ rows: [[gone]], notFetched: 1 });
  expect(await wholeTexts([[kept]], failing, 10)).toEqual({ rows: [[kept]], notFetched: 1 });
});

it("exports the whole database with every text whole, which Python builds into SQLite", async () => {
  const { sql, store, now, texts, transcript } = filled();
  trimAll(store, now);
  sql.exec(
    "INSERT INTO tool_calls (agent_id, entry, call_id, name, arguments, at) VALUES ('a', 1, 'x', 'bash', '{}', 1)",
  );
  const lines: Array<string> = [];
  const { counts, notFetched } = await exportLines(
    {
      schema: async () => store.exportSchema(),
      page: async (table, after) => {
        const page = store.exportPage(table, after, 3000);
        return { ...page, ...(await wholeTexts(page.rows, transcript, Infinity)) };
      },
    },
    async (line) => {
      lines.push(line);
    },
  );
  expect(counts).toMatchObject({ messages: 4, tool_calls: 1, turns: 1 });
  expect(notFetched).toBe(0);
  const folder = mkdtempSync(join(tmpdir(), "sessions-export-"));
  const parts = lines.map((line, at) => {
    const part = join(folder, `part.${at}`);
    writeFileSync(part, line);
    return part;
  });
  const built = spawnSync("python3", ["-c", LOADER, join(folder, "s.db"), ...parts]);
  expect(built.stderr.toString()).toBe("");
  expect(readdirSync(folder)).toEqual(["s.db"]);
  const copy = new DatabaseSync(join(folder, "s.db"));
  expect(
    copy
      .prepare("SELECT text FROM messages ORDER BY entry")
      .all()
      .map(({ text }) => text),
  ).toEqual([texts.said, texts.old, texts.short, texts.recent]);
  expect(
    copy
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('messages_agent_at', 'feedback', 'sync', 'trimmed') ORDER BY name",
      )
      .all()
      .map(({ name }) => name),
  ).toEqual(["feedback", "messages_agent_at"]);
  expect(copy.prepare("SELECT COUNT(*) AS n FROM turns").get()).toEqual({ n: 1 });
  const left = sql
    .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .toArray()
    .map(({ name }) => name)
    .filter((name) => !store.exportSchema().some((made) => made.name === name));
  expect(left).toEqual(["sync", "trimmed"]);
});

it("drops the compressed copies the release before kept, leaving where the whole text is", async () => {
  const { sql, texts } = filled();
  const head = texts.old.slice(0, 600);
  const tail = texts.old.slice(-400);
  sql.exec("ALTER TABLE messages ADD COLUMN text_gz BLOB");
  sql.exec(
    "CREATE TABLE compression (through_at INTEGER NOT NULL, through_rowid INTEGER NOT NULL)",
  );
  sql.exec(`INSERT INTO compression VALUES (${2 * DAY}, 99)`);
  sql.exec(
    "UPDATE messages SET text = ?, text_gz = ? WHERE entry = 2",
    `${head}\n… ${texts.old.length} characters in all; text_gz has them compressed …\n${tail}`,
    new ArrayBuffer(4),
  );
  new SessionStore(sql);
  expect(sql.exec("SELECT text, text_gz FROM messages WHERE entry = 2").toArray()).toEqual([
    { text: keptOf(texts.old, { agentId: "a", entry: 2, seq: 0 }), text_gz: null },
  ]);
  expect(sql.exec("SELECT name FROM sqlite_master WHERE name = 'compression'").toArray()).toEqual(
    [],
  );
});

it("sends several lines at once but not all, each under its own number", async () => {
  const waiting: Array<() => void> = [];
  const sent: Array<string> = [];
  const sending = inParallel(async (line, index) => {
    sent.push(`${index}${line}`);
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  });
  let appended = 0;
  const all = (async () => {
    for (const line of "abcdef") {
      await sending.append(line);
      appended += 1;
    }
  })();
  await expect.poll(() => sent).toEqual(["0a", "1b", "2c", "3d"]);
  expect(appended).toBe(3);
  waiting.shift()?.();
  await expect.poll(() => sent).toEqual(["0a", "1b", "2c", "3d", "4e"]);
  for (; appended < 6; await new Promise(setImmediate)) {
    waiting.shift()?.();
  }
  await all;
  waiting.forEach((resolve) => resolve());
  await sending.settled();
  sending.check();
  expect(sent).toHaveLength(6);
});

it("stops at the first line that can't be sent, once the others have ended", async () => {
  const slow = Promise.withResolvers<void>();
  const sending = inParallel(async (line) => {
    if (line === "b") {
      throw new Error("no room");
    }
    await slow.promise;
  });
  await sending.append("a");
  await sending.append("b");
  await new Promise(setImmediate);
  await expect(sending.append("c")).rejects.toThrow("no room");
  let isSettled = false;
  const settled = sending.settled().then(() => {
    isSettled = true;
  });
  await new Promise(setImmediate);
  expect(isSettled).toBe(false);
  slow.resolve();
  await settled;
  expect(() => sending.check()).toThrow("no room");
});
