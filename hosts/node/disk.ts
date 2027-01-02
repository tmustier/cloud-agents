import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { BlobMeta, BlobStore, Database, Value, Wakes } from "./ports.ts";

/** One SQLite file for each object, in a folder. */
export const diskObjects = (folder: string) => ({
  open: async (name: string): Promise<Database> => {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    return fileDatabase(join(folder, `${name}.sqlite`));
  },
});

/** A server's list of the objects it has, in a database. */
export function wakesIn(db: Database): Wakes {
  db.script(`CREATE TABLE IF NOT EXISTS held (kind TEXT, id TEXT, name TEXT, at INTEGER, PRIMARY KEY (kind, id)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS held_at ON held (at) WHERE at IS NOT NULL;`);
  const rows = (sql: string, ...bindings: Array<Value>) => db.all(sql, bindings).rows;
  const one = ([kind, id, name, at]: Array<Value>) => ({
    kind: String(kind),
    id: String(id),
    ...(name !== null && { name: String(name) }),
    ...(at !== null && { at: Number(at) }),
  });
  return {
    hold: (kind, id, name) => void rows("INSERT OR REPLACE INTO held VALUES (?, ?, ?, NULL)", kind, id, name ?? null),
    set: (kind, id, name, at) =>
      void (at === undefined
        ? rows("DELETE FROM held WHERE kind = ? AND id = ?", kind, id)
        : rows("INSERT OR REPLACE INTO held VALUES (?, ?, ?, ?)", kind, id, name ?? null, at)),
    due: (now) => ({
      due: rows("SELECT kind, id, name, at FROM held WHERE at IS NOT NULL AND at <= ? ORDER BY at", now).map((row) => ({ ...one(row), at: Number(row[3]) })),
      next: (rows("SELECT MIN(at) FROM held WHERE at > ?", now)[0]?.[0] ?? undefined) as number | undefined,
    }),
    all: () => rows("SELECT kind, id, name, at FROM held").map(one),
    confirmed: () => db.confirmed(),
  };
}

/** How many statements ran, and how many of them ended a transaction. */
export const ran = { statements: 0, commits: 0 };

export function fileDatabase(path: string, settings = ""): Database {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;" + settings);
  type Kept = { statement: StatementSync; columns: Array<string>; isRead: boolean };
  const prepared = new Map<string, Kept>();
  const drop = () => {
    for (const { statement } of prepared.values()) {
      (statement as StatementSync & { close(): void }).close();
    }
    prepared.clear();
  };
  const kept = (sql: string): Kept => {
    const known = prepared.get(sql);
    if (known !== undefined) {
      return known;
    }
    const statement = db.prepare(sql);
    statement.setReturnArrays(true);
    const made = { statement, columns: statement.columns().map(({ name }) => name), isRead: /^\s*(SELECT|PRAGMA)\b/i.test(sql) };
    if (prepared.size > 500) {
      drop();
    }
    prepared.set(sql, made);
    return made;
  };
  const totalChanges = () => kept("SELECT total_changes()").statement.all()[0] as unknown as [number];
  const first = (sql: string) => (kept(sql).statement.all()[0] as unknown as [number])[0];
  let pageSize: number | undefined;
  return {
    all: (sql, bindings) => {
      ran.statements++;
      const { statement, columns, isRead } = kept(sql);
      if (columns.length === 0) {
        // Nothing comes back, so SQLite says by itself how many rows it changed.
        return { columns, rows: [], changes: Number(statement.run(...(bindings as Array<string>)).changes) };
      }
      const before = isRead ? 0 : totalChanges()[0];
      const rows = statement.all(...(bindings as Array<string>)) as unknown as Array<Array<Value>>;
      return { columns, rows, changes: isRead ? 0 : totalChanges()[0] - before };
    },
    script: (sql) => {
      ran.statements++;
      ran.commits += Number(sql === "COMMIT");
      sql.includes(";") ? db.exec(sql) : kept(sql).statement.run();
    },
    confirmed: () => undefined,
    get size() {
      pageSize ??= first("PRAGMA page_size");
      return first("PRAGMA page_count") * pageSize;
    },
    quiet: () => {
      drop();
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
