import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HeldBy, loggedObjects, Lost, type Peer } from "./logged.ts";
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
    read: async (name, after = 0) => {
      const { base, entries } = of(name);
      const from = base !== undefined && base.at > after ? base.at : after;
      return {
        ...(base !== undefined && base.at > after && { base }),
        entries: [...entries].flatMap(([at, entry]) => (at > from ? [{ at, entry }] : [])).toSorted((a, b) => a.at - b.at),
      };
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
const server = (log: Log, address: string) => {
  const self: Peer = { id: address, address };
  return { self, ...loggedObjects(mkdtempSync(join(tmpdir(), "logged-")), log, self) };
};
const soon = () => new Promise((resolve) => setTimeout(resolve, 50));
const never = () => assert.fail("nobody took it");

test("another server has all that was confirmed, across many bases", async () => {
  const log = memory();
  const first = await server(log, "a").open("Agent/x", never);
  first.script("CREATE TABLE lines (at INTEGER PRIMARY KEY, text TEXT)");
  for (let at = 0; at < 3000; at++) {
    first.all("INSERT INTO lines VALUES (?, ?)", [at, `${at} `.repeat(500)]);
    at % 50 === 0 && (await first.confirmed());
  }
  await first.confirmed();
  await soon();
  assert.ok((await log.read("Agent/x")).base, "it was made short at least once");
  const second = await server(log, "b").open("Agent/x", () => {});
  assert.deepEqual(second.all("SELECT count(*), sum(length(text)) FROM lines", []).rows, first.all("SELECT count(*), sum(length(text)) FROM lines", []).rows);
  assert.deepEqual(second.all("PRAGMA integrity_check", []).rows, [["ok"]]);
});

test("a server loses the object that another took, confirms nothing more of it, and keeps its others", async () => {
  const log = memory();
  const old = server(log, "a");
  const lost: Array<Lost> = [];
  const taken = await old.open("Agent/x", (why) => void lost.push(why));
  const kept = await old.open("Agent/y", never);
  taken.script("CREATE TABLE t (x)");
  kept.script("CREATE TABLE t (x)");
  await Promise.all([taken.confirmed(), kept.confirmed()]);
  await server(log, "b").open("Agent/x", never);
  taken.all("INSERT INTO t VALUES (1)", []);
  kept.all("INSERT INTO t VALUES (1)", []);
  const isConfirmed = await Promise.resolve(taken.confirmed()).then(
    () => true,
    () => false,
  );
  await kept.confirmed();
  assert.deepEqual([isConfirmed, lost.length, lost[0]?.isFresh], [false, 1, false]);
});

test("a server leaves an object to the one that has it, unless it may take it, or it was released", async () => {
  const log = memory();
  const a = server(log, "a");
  const b = server(log, "b");
  const held = await a.open("Agent/x", () => {});
  held.script("CREATE TABLE t (x)");
  await held.confirmed();
  await assert.rejects(b.open("Agent/x", never, () => false), (error) => error instanceof HeldBy && error.peer.id === "a");
  await held.release();
  const next = await b.open("Agent/x", never, () => false);
  assert.deepEqual(next.all("SELECT count(*) FROM t", []).rows, [[0]]);
  await assert.rejects(a.open("Agent/x", never, () => false), HeldBy);
  await a.open("Agent/x", never, (holder) => holder.id === "b");
});
