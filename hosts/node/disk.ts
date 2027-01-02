import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { BlobMeta, BlobStore, Database, Value, Wake, Wakes } from "./ports.ts";

/** One SQLite file for each object, in a folder. */
export const diskObjects = (folder: string) => ({
  open: async (name: string): Promise<Database> => {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    return fileDatabase(join(folder, `${name}.sqlite`));
  },
});

/** A server's list of the objects it is to wake. The time in an object's own storage decides; this finds it in time. */
export function wakesIn(db: Database): Wakes {
  db.script(`CREATE TABLE IF NOT EXISTS alarms (kind TEXT, id TEXT, name TEXT, at INTEGER, PRIMARY KEY (kind, id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS alarms_at ON alarms (at);`);
  const rows = (sql: string, ...bindings: Array<Value>) => db.all(sql, bindings).rows;
  const wake = ([kind, id, name, at]: Array<Value>): Wake => ({
    kind: String(kind),
    id: String(id),
    ...(name !== null && { name: String(name) }),
    at: Number(at),
  });
  return {
    set: (kind, id, name, at) =>
      void (at === undefined
        ? rows("DELETE FROM alarms WHERE kind = ? AND id = ?", kind, id)
        : rows("INSERT OR REPLACE INTO alarms VALUES (?, ?, ?, ?)", kind, id, name ?? null, at)),
    due: (now) => ({
      due: rows("SELECT kind, id, name, at FROM alarms WHERE at <= ? ORDER BY at", now).map(wake),
      next: (rows("SELECT MIN(at) FROM alarms WHERE at > ?", now)[0]?.[0] ?? undefined) as number | undefined,
    }),
    all: () => rows("SELECT kind, id, name, at FROM alarms").map(wake),
    confirmed: () => db.confirmed(),
  };
}

export function fileDatabase(path: string, settings = ""): Database {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;" + settings);
  const prepared = new Map<string, StatementSync>();
  const total = db.prepare("SELECT total_changes() AS n");
  const changes = () => total.get()?.["n"] as number;
  const statement = (sql: string): StatementSync => {
    const known = prepared.get(sql);
    if (known !== undefined) {
      return known;
    }
    const made = db.prepare(sql);
    made.setReturnArrays(true);
    if (prepared.size > 500) {
      for (const statement of prepared.values()) {
        (statement as StatementSync & { close(): void }).close();
      }
      prepared.clear();
    }
    prepared.set(sql, made);
    return made;
  };
  return {
    all: (sql, bindings) => {
      const before = changes();
      const made = statement(sql);
      const rows = made.all(...(bindings as Array<string>)) as unknown as Array<Array<Value>>;
      return { columns: made.columns().map(({ name }) => name), rows, changes: changes() - before };
    },
    script: (sql) => db.exec(sql),
    confirmed: () => undefined,
    get size() {
      const of = (what: string) => Object.values(db.prepare(`PRAGMA ${what}`).get() ?? {})[0] as number;
      return of("page_count") * of("page_size");
    },
    quiet: () => {
      for (const statement of prepared.values()) {
        (statement as StatementSync & { close(): void }).close();
      }
      prepared.clear();
      db.exec("PRAGMA shrink_memory");
    },
    close: () => db.close(),
  };
}

/** Each blob is a file, named by its key's hash so that any key will do, beside one that says what it is. */
export function diskBlobs(folder: string): BlobStore {
  const at = (key: string) => {
    const hash = createHash("sha256").update(key).digest("hex");
    return join(folder, hash.slice(0, 2), hash);
  };
  const head = async (key: string): Promise<(BlobMeta & { key: string; file: string }) | undefined> => {
    try {
      return JSON.parse(await readFile(`${at(key)}.json`, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
  };
  return {
    head,
    read: (key, range) =>
      Readable.toWeb(
        Readable.from(
          (async function* () {
            const meta = await head(key);
            if (meta === undefined) {
              throw new Error(`No blob ${key}`);
            }
            if (range?.length === 0) {
              return;
            }
            yield* createReadStream(
              join(folder, meta.file),
              range && { start: range.offset, end: range.offset + range.length - 1 },
            );
          })(),
          { objectMode: false },
        ),
      ) as ReadableStream<Uint8Array>,
    write: async (key, body, { http, custom }) => {
      const path = at(key);
      await mkdir(dirname(path), { recursive: true });
      // A new file each time, so that a reader of the one before still has it whole.
      const file = `${path}.${randomUUID()}`;
      const md5 = createHash("md5");
      let size = 0;
      const bytes = body instanceof Uint8Array ? [body] : Readable.fromWeb(body as never);
      try {
        await pipeline(
          Readable.from(bytes),
          async function* (chunks) {
            for await (const chunk of chunks) {
              md5.update(chunk);
              size += chunk.byteLength;
              yield chunk;
            }
          },
          createWriteStream(file),
        );
      } catch (error) {
        await rm(file, { force: true });
        throw error;
      }
      const before = await head(key);
      const meta = { key, file: file.slice(folder.length + 1), size, etag: md5.digest("hex"), uploaded: Date.now(), http, custom };
      await writeFile(`${file}.json`, JSON.stringify(meta));
      await rename(`${file}.json`, `${path}.json`);
      if (before !== undefined) {
        await rm(join(folder, before.file), { force: true });
      }
      return meta;
    },
    delete: async (keys) => {
      for (const key of keys) {
        const meta = await head(key);
        await rm(`${at(key)}.json`, { force: true });
        if (meta !== undefined) {
          await rm(join(folder, meta.file), { force: true });
        }
      }
    },
    keys: async (prefix) => {
      const keys: Array<string> = [];
      for (const part of await readdir(folder).catch(() => [])) {
        for (const name of await readdir(join(folder, part))) {
          if (/^[0-9a-f]{64}\.json$/.test(name)) {
            const { key } = JSON.parse(await readFile(join(folder, part, name), "utf8"));
            if (key.startsWith(prefix)) {
              keys.push(key);
            }
          }
        }
      }
      return keys.toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    },
  };
}
