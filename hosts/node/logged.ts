import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as rest } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { fileDatabase, objectsIn } from "./disk.ts";
import { gate } from "./gate.ts";
import type { Database, Log, ObjectStore } from "./ports.ts";

// agent-default (not a user rule): 2027-01-01
const REBASE_BYTES = 4 * 2 ** 20;
const HEAD = 32;

/** A server. The later one started, the higher its rank: the number under which it claimed the log that all open first. */
type Writer = { id: Buffer; rank: number };

/** An entry: who wrote it, where in the write-ahead log its bytes belong, and those bytes. */
const entryOf = (writer: Writer, offset: number, bytes: Uint8Array): Uint8Array => {
  const head = Buffer.alloc(HEAD);
  writer.id.copy(head);
  head.writeDoubleBE(offset, 16);
  head.writeDoubleBE(writer.rank, 24);
  return Buffer.concat([head, zstdCompressSync(bytes)]);
};

const baseOf = ({ rank }: Writer, file: Uint8Array): Uint8Array => {
  const head = Buffer.alloc(8);
  head.writeDoubleBE(rank);
  return Buffer.concat([head, zstdCompressSync(file)]);
};

/**
 * SQLite beside the program, as its answers must come at once, whose every commit goes to a log elsewhere. This machine
 * keeps nothing that matters: whoever opens the log next has all that anybody was told.
 */
export function loggedObjects(folder: string, log: Log, lost: (why: Error) => void): Promise<ObjectStore> {
  rmSync(folder, { recursive: true, force: true });
  const writer: Writer = { id: randomBytes(16), rank: 0 };
  const opened = new Map<string, Database>();
  return objectsIn((name) =>
    gate.exit(async () => {
      const path = join(folder, `${name}.sqlite`);
      mkdirSync(dirname(path), { recursive: true });
      // One that was reset may still have entries on their way, which the next has to find.
      for (let wait = opened.get(name)?.confirmed(); wait !== undefined; wait = opened.get(name)?.confirmed()) {
        await wait;
      }
      const from = await restore(path, name, log, writer, lost);
      writer.rank ||= from;
      const made = shipped(path, name, log, writer, from, lost);
      opened.set(name, made);
      return made;
    }),
  );
}

const retried = async <T>(work: () => Promise<T>): Promise<T> => {
  for (let wait = 50; ; wait = Math.min(5000, wait * 2)) {
    try {
      return await work();
    } catch (error) {
      console.error("The log did not answer, trying again", error);
      await rest(wait);
    }
  }
};

/** Claims the log, so that its owner until now can't write to it any more, and builds the database it holds. */
async function restore(path: string, name: string, log: Log, writer: Writer, lost: (why: Error) => void): Promise<number> {
  for (;;) {
    const { base, entries } = await retried(() => log.read(name));
    const at = (entries.at(-1)?.at ?? base?.at ?? 0) + 1;
    const ranks = [base && Buffer.from(base.bytes).readDoubleBE(0), ...entries.map(({ entry }) => Buffer.from(entry).readDoubleBE(24))];
    if (writer.rank > 0 && ranks.some((rank) => rank !== undefined && rank > writer.rank)) {
      // One that was replaced may still be asked for an object it never had, and must not take that from its successor.
      lost(new Error(`A newer server has ${name}`));
      await new Promise(() => {});
    }
    if (!(await retried(() => log.append(name, at, entryOf(writer, -1, new Uint8Array()))))) {
      continue;
    }
    const wal = `${path}-wal`;
    for (const end of ["", "-wal", "-shm"]) {
      rmSync(path + end, { force: true });
    }
    if (base === undefined) {
      // SQLite drops a write-ahead log that it finds beside an empty file.
      const db = new DatabaseSync(path);
      db.exec("PRAGMA journal_mode = WAL");
      db.close();
    } else {
      writeFileSync(path, zstdDecompressSync(base.bytes.subarray(8)));
    }
    const fold = () => {
      const db = new DatabaseSync(path);
      db.exec("PRAGMA journal_mode = WAL; SELECT count(*) FROM sqlite_schema; PRAGMA wal_checkpoint(TRUNCATE);");
      db.close();
    };
    let isOpen = false;
    for (const { entry } of entries) {
      const offset = Buffer.from(entry).readDoubleBE(16);
      if (offset < 0) {
        continue;
      }
      if (offset === 0 && isOpen) {
        fold();
      }
      isOpen = true;
      const file = openSync(wal, offset === 0 ? "w" : "r+");
      writeSync(file, zstdDecompressSync(entry.subarray(HEAD)), 0, undefined, offset);
      closeSync(file);
    }
    if (isOpen) {
      fold();
    }
    return at;
  }
}

function shipped(path: string, name: string, log: Log, writer: Writer, from: number, lost: (why: Error) => void): Database {
  const db = fileDatabase(path, "PRAGMA wal_autocheckpoint = 0; PRAGMA cache_spill = OFF; PRAGMA synchronous = OFF;");
  const wal = `${path}-wal`;
  let at = from;
  let taken = 0;
  let isInTransaction = false;
  let waiting: Array<{ offset: number; bytes: Buffer } | { base: Buffer }> = [];
  let isShipping = false;
  let onItsWay: Promise<void> | undefined;
  let next = Promise.withResolvers<void>();

  const append = async (offset: number, bytes: Uint8Array) => {
    const entry = entryOf(writer, offset, bytes);
    const number = at + 1;
    const isOurs = await retried(async () => {
      if (await log.append(name, number, entry)) {
        return true;
      }
      // An append whose answer got lost had arrived all the same.
      const there = (await log.read(name)).entries.find((one) => one.at === number);
      return there !== undefined && Buffer.compare(there.entry, entry) === 0;
    });
    if (!isOurs) {
      lost(new Error(`Another server has taken over ${name}`));
      await new Promise(() => {});
    }
    at = number;
  };
  const ship = async () => {
    isShipping = true;
    while (waiting.length > 0) {
      const batch = waiting;
      const { promise, resolve } = next;
      waiting = [];
      onItsWay = promise;
      next = Promise.withResolvers();
      for (let first = 0; first < batch.length; ) {
        const one = batch[first]!;
        if ("base" in one) {
          const upTo = at;
          void retried(() => log.rebase(name, upTo, baseOf(writer, one.base)));
          first++;
          continue;
        }
        const parts: Array<Buffer> = [];
        let end = one.offset;
        for (let part = batch[first]; part !== undefined && "bytes" in part && part.offset === end; part = batch[first]) {
          parts.push(part.bytes);
          end += part.bytes.length;
          first++;
        }
        await append(one.offset, Buffer.concat(parts));
      }
      onItsWay = undefined;
      resolve();
    }
    isShipping = false;
  };
  const take = () => {
    const size = statSync(wal, { throwIfNoEntry: false })?.size ?? 0;
    if (size > taken) {
      const bytes = Buffer.allocUnsafe(size - taken);
      const file = openSync(wal, "r");
      readSync(file, bytes, 0, bytes.length, taken);
      closeSync(file);
      waiting.push({ offset: taken, bytes });
      taken = size;
      if (taken > Math.max(REBASE_BYTES, db.size)) {
        db.script("PRAGMA wal_checkpoint(TRUNCATE)");
        taken = 0;
        waiting.push({ base: readFileSync(path) });
      }
      if (!isShipping) {
        // What stores it must not itself wait for it.
        gate.exit(() => void ship());
      }
    }
  };
  take();
  return {
    all: (sql, bindings) => {
      const made = db.all(sql, bindings);
      if (!isInTransaction && made.changes > 0) {
        take();
      }
      return made;
    },
    script: (sql) => {
      db.script(sql);
      isInTransaction = sql === "BEGIN" || (isInTransaction && sql !== "COMMIT" && sql !== "ROLLBACK");
      if (!isInTransaction) {
        take();
      }
    },
    get size() {
      return db.size;
    },
    confirmed: () => (waiting.length > 0 ? next.promise : onItsWay),
    close: () => db.close(),
  };
}
