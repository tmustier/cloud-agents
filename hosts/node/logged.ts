import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as rest } from "node:timers/promises";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { fileDatabase } from "./disk.ts";
import { gate } from "./gate.ts";
import type { Database, Log } from "./ports.ts";

// agent-default (not a user rule): 2027-01-01
const REBASE_BYTES = 4 * 2 ** 20;
const HEAD = 24;

/** A server, as others reach it. */
export type Peer = { id: string; address: string };

/** Another server took the object. `isFresh` when nothing this one did with it was stored, so that it can be done again there. */
export class Lost extends Error {
  readonly isFresh: boolean;
  constructor(name: string, isFresh: boolean) {
    super(`Another server has taken over ${name}`);
    this.isFresh = isFresh;
  }
}

/** Another server has the object, and is there as far as this one knows. */
export class HeldBy extends Error {
  readonly peer: Peer;
  constructor(name: string, peer: Peer) {
    super(`${name} is on ${peer.address}`);
    this.peer = peer;
  }
}

const SLOW_MS = Number(process.env["HOST_SLOW_MS"] ?? 0);
const CLAIM = -1;
const RELEASE = -2;

/** An entry: who wrote it, where in the write-ahead log its bytes belong, and those bytes. A claim and a release have no place there. */
const entryOf = (writer: Buffer, offset: number, bytes: Uint8Array): Uint8Array => {
  const head = Buffer.alloc(HEAD);
  writer.copy(head);
  head.writeDoubleBE(offset, 16);
  return Buffer.concat([head, zstdCompressSync(bytes)]);
};

/** What all entries up to one come to, and who had the object then. */
const baseOf = (holder: Peer, file: Uint8Array): Uint8Array => {
  const who = Buffer.from(JSON.stringify(holder));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(who.length);
  return Buffer.concat([length, who, zstdCompressSync(file)]);
};
const fileOf = (base: Uint8Array) => zstdDecompressSync(base.subarray(4 + Buffer.from(base).readUInt32BE(0)));

/** Who has the log, by its last claim that no release followed. */
const holderOf = (base: { bytes: Uint8Array } | undefined, entries: ReadonlyArray<{ entry: Uint8Array }>): Peer | undefined => {
  const last = entries.findLast(({ entry }) => Buffer.from(entry).readDoubleBE(16) < 0);
  if (last !== undefined) {
    return Buffer.from(last.entry).readDoubleBE(16) === CLAIM ? JSON.parse(zstdDecompressSync(last.entry.subarray(HEAD)).toString()) : undefined;
  }
  return base && JSON.parse(Buffer.from(base.bytes).subarray(4, 4 + Buffer.from(base.bytes).readUInt32BE(0)).toString());
};

export type Logged = Database & {
  /** The number of the entry with which this server took it. */
  readonly claimed: number;
  /** Nothing more of this is stored before `first` is. */
  after(first: Promise<void>): void;
  /** Says in the log that this server no longer has it, so that the next needn't ask. */
  release(): Promise<void>;
};

/**
 * SQLite beside the program, as its answers must come at once, whose every commit goes to a log elsewhere. This machine
 * keeps nothing that matters: whoever opens the log next has all that anybody was told, and the one before it can
 * store nothing more.
 */
export function loggedObjects(folder: string, log: Log, self: Peer) {
  rmSync(folder, { recursive: true, force: true });
  const writer = randomBytes(16);
  const claim = Buffer.from(JSON.stringify(self));
  const opened = new Map<string, Logged>();
  return {
    /** Fails with `HeldBy` when a server has it from which this one `mayTake` nothing. */
    open: (name: string, lost: (why: Lost) => void, mayTake: (holder: Peer) => boolean | Promise<boolean> = () => true): Promise<Logged> =>
      gate.exit(async () => {
        const path = join(folder, `${name}.sqlite`);
        mkdirSync(dirname(path), { recursive: true });
        // One that was reset may still have entries on their way, which the next has to find.
        for (let wait = opened.get(name)?.confirmed(); wait !== undefined; wait = opened.get(name)?.confirmed()) {
          if ((await wait.then(() => true, () => false)) === false) {
            break;
          }
        }
        const from = await restore(path, log, name, entryOf(writer, CLAIM, claim), mayTake);
        const made = shipped(path, name, log, writer, self, from, lost);
        const { close } = made;
        made.close = () => {
          close();
          void Promise.resolve(made.confirmed())
            .catch(() => {})
            .then(() => void (opened.get(name) === made && opened.delete(name)));
        };
        opened.set(name, made);
        return made;
      }),
  };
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

/** Claims the log, so that whoever had it can't write to it any more, and builds the database it holds. */
async function restore(path: string, log: Log, name: string, claim: Uint8Array, mayTake: (holder: Peer) => boolean | Promise<boolean>): Promise<number> {
  for (;;) {
    const from = performance.now();
    const { base, entries } = await retried(() => log.read(name));
    const read = performance.now();
    const holder = holderOf(base, entries);
    if (holder !== undefined && !(await mayTake(holder))) {
      throw new HeldBy(name, holder);
    }
    const asked = performance.now();
    const at = (entries.at(-1)?.at ?? base?.at ?? 0) + 1;
    if (!(await retried(() => log.append(name, at, claim)))) {
      continue;
    }
    if (SLOW_MS > 0 && performance.now() - from > SLOW_MS) {
      const ms = [read - from, asked - read, performance.now() - asked].map(Math.round);
      console.error(`slow to take ${name.slice(0, 24)}: read in ${ms[0]} ms (${base?.bytes.length ?? 0} bytes and ${entries.length} entries), asked its holder ${ms[1]}, claimed ${ms[2]}`);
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
      writeFileSync(path, fileOf(base.bytes));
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

function shipped(path: string, name: string, log: Log, writer: Buffer, self: Peer, from: number, lost: (why: Lost) => void): Logged {
  const db = fileDatabase(path, "PRAGMA wal_autocheckpoint = 0; PRAGMA cache_spill = OFF; PRAGMA synchronous = OFF;");
  const wal = `${path}-wal`;
  let at = from;
  let taken = 0;
  let isInTransaction = false;
  let waiting: Array<{ offset: number; bytes: Buffer } | { base: Buffer }> = [];
  let isShipping = false;
  let onItsWay: Promise<void> | undefined;
  let next = Promise.withResolvers<void>();
  let failed: Promise<void> | undefined;
  let firsts: Array<Promise<void>> = [];
  let isClosed = false;
  const quiet = (one: Promise<void>) => (one.catch(() => {}), one);
  quiet(next.promise);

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
      throw new Lost(name, at === from);
    }
    at = number;
  };
  const ship = async () => {
    isShipping = true;
    while (waiting.length > 0) {
      const batch = waiting;
      const { promise, resolve, reject } = next;
      waiting = [];
      onItsWay = promise;
      next = Promise.withResolvers();
      quiet(next.promise);
      try {
        await Promise.all(firsts.splice(0));
        for (let first = 0; first < batch.length; ) {
          const one = batch[first]!;
          if ("base" in one) {
            const upTo = at;
            void retried(() => log.rebase(name, upTo, baseOf(self, one.base)));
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
      } catch (error) {
        failed = quiet(Promise.reject(error));
        reject(error);
        next.reject(error);
        lost(error instanceof Lost ? error : new Lost(name, false));
        return;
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
      if (taken > REBASE_BYTES && taken > db.size) {
        db.script("PRAGMA wal_checkpoint(TRUNCATE)");
        taken = 0;
        waiting.push({ base: readFileSync(path) });
      }
      if (!isShipping && failed === undefined) {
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
    confirmed: () => failed ?? (waiting.length > 0 ? next.promise : onItsWay),
    quiet: () => void (isClosed || db.quiet?.()),
    claimed: from,
    after: (first) => void firsts.push(first),
    release: async () => {
      if (failed === undefined && !isShipping && waiting.length === 0) {
        await log.append(name, at + 1, entryOf(writer, RELEASE, new Uint8Array())).catch(() => {});
      }
    },
    close: () => {
      if (!isClosed) {
        isClosed = true;
        db.close();
        for (const end of ["", "-wal", "-shm"]) {
          rmSync(path + end, { force: true });
        }
      }
    },
  };
}
