import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loggedObjects } from "./logged.ts";
import type { Log } from "./ports.ts";

function memory(): Log {
  const kept = new Map<string, { base?: { at: number; bytes: Uint8Array }; entries: Map<number, Uint8Array> }>();
  const of = (name: string) => {
    const log = kept.get(name) ?? { entries: new Map() };
    kept.set(name, log);
    return log;
  };
  return {
    append: async (name, at, entry) => !of(name).entries.has(at) && of(name).entries.set(at, entry) !== undefined,
    read: async (name) => {
      const { base, entries } = of(name);
      return { ...(base && { base }), entries: [...entries].map(([at, entry]) => ({ at, entry })).toSorted((a, b) => a.at - b.at) };
    },
    rebase: async (name, at, bytes) => {
      const log = of(name);
      log.base = { at, bytes };
      for (const one of log.entries.keys()) {
        one <= at && log.entries.delete(one);
      }
    },
  };
}
const folder = () => mkdtempSync(join(tmpdir(), "logged-"));
const server = async (log: Log) => {
  const stopped: Array<string> = [];
  return { stopped, objects: await loggedObjects(folder(), log, (why) => void stopped.push(why.message)) };
};
const soon = () => new Promise((resolve) => setTimeout(resolve, 50));

test("another server has all that was confirmed, across many bases", async () => {
  const log = memory();
  const first = await (await server(log)).objects.open("Agent", "a");
  first.script("CREATE TABLE lines (at INTEGER PRIMARY KEY, text TEXT)");
  for (let at = 0; at < 3000; at++) {
    first.all("INSERT INTO lines VALUES (?, ?)", [at, `${at} `.repeat(500)]);
    at % 50 === 0 && (await first.confirmed());
  }
  await first.confirmed();
  await soon();
  assert.ok((await log.read("Agent/a")).base, "it was made short at least once");
  const second = await (await server(log)).objects.open("Agent", "a");
  assert.deepEqual(second.all("SELECT count(*), sum(length(text)) FROM lines", []).rows, first.all("SELECT count(*), sum(length(text)) FROM lines", []).rows);
  assert.deepEqual(second.all("PRAGMA integrity_check", []).rows, [["ok"]]);
});

test("a server that was replaced stops, and confirms nothing more", async () => {
  const log = memory();
  const old = await server(log);
  const its = await old.objects.open("Agent", "a");
  its.script("CREATE TABLE t (x)");
  await its.confirmed();
  const now = await server(log);
  await now.objects.open("Agent", "a");
  its.all("INSERT INTO t VALUES (1)", []);
  const isConfirmed = await Promise.race([its.confirmed()?.then(() => true), soon().then(() => false)]);
  assert.deepEqual([isConfirmed, old.stopped.length, now.stopped.length], [false, 1, 0]);
});

test("a server that was replaced can't take an object it never had from its successor", async () => {
  const log = memory();
  const old = await server(log);
  const now = await server(log);
  const its = await now.objects.open("Agent", "new");
  void old.objects.open("Agent", "new");
  await soon();
  its.script("CREATE TABLE t (x)");
  await its.confirmed();
  assert.deepEqual([old.stopped.length, now.stopped.length], [1, 0]);
});
